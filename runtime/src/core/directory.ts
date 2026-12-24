/**
 * The directory: a stable DO in the home region that maps the object to its
 * current topology (leader + copies). Routers cache it; they never ask per op.
 *
 * It is also the fence for leadership: a topology is accepted only if it is
 * newer (epoch, then version) than the one it holds, so a sealed or reset
 * leader can never point routers back at itself.
 */
import { type Deps, type Topology, names } from "./node.js";

export class Directory {
  private topo: Topology | null = null;
  /** Resets run one at a time, so two concurrent resets cannot share an epoch. */
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    readonly name: string,
    private deps: Deps,
  ) {}

  async handle(method: string, args: any): Promise<unknown> {
    switch (method) {
      case "topology": return this.topo;
      case "setTopology": return this.setTopology(args);
      case "reset": {
        const run = this.lock.then(() => this.reset(args));
        this.lock = run.catch(() => {});
        return run;
      }
      default: throw new Error(`directory: unknown method ${method}`);
    }
  }

  private setTopology(t: Topology) {
    const cur = this.topo;
    if (cur && (t.epoch < cur.epoch || (t.epoch === cur.epoch && t.version <= cur.version))) {
      return { ok: false, current: cur };
    }
    this.topo = t;
    return { ok: true };
  }

  /** Start a new epoch: a fresh leader (new DO names), and retire the old one. */
  private async reset(params: unknown) {
    const { net, config } = this.deps;
    const old = this.topo;
    // The epoch is durable: after a restart, new DO names never reuse old ones.
    const stored = Number((await this.deps.storage.get("epoch")) ?? 0);
    const epoch = Math.max(old?.epoch ?? 0, stored) + 1;
    await this.deps.storage.put("epoch", epoch);
    const obj = names.parse(this.name).obj;
    // Fence the old epoch first so its late topology updates are rejected.
    this.topo = { epoch, version: 0, leader: { name: "", region: config.home }, copies: [] };
    if (old?.leader.name) await net.call(config.home, old.leader.name, "retire").catch(() => {});
    const leader = names.leader(obj, epoch, config.home, 0);
    await net.call(config.home, leader, "init", { params });
    return { ok: true, epoch };
  }
}
