/**
 * The directory: a stable DO in the home region that maps the object to its
 * current topology (leader + copies). Routers cache it; they never ask per op.
 *
 * It is also the fence for leadership: a topology is accepted only if it is
 * newer (epoch, then version) than the one it holds, so a sealed or reset
 * leader can never point routers back at itself.
 *
 * Everything it knows is durable, including an outbox of control messages a
 * reset still owes (`retire` to the old leader, `init` to the new one). They
 * are idempotent and are resent until acknowledged, across restarts.
 */
import { DurableNode } from "./durable.js";
import { type Deps, type Topology, names } from "./node.js";

/** How long `reset` waits for the new leader before reporting that it is still trying. */
const RESET_TIMEOUT_MS = 10_000;

export class Directory extends DurableNode {
  private topo: Topology | null = null;
  private retiring: string[] = [];
  private starting: { leader: string; params: unknown } | null = null;
  private delivering: Promise<void> | null = null;
  /** Resets run one at a time, so two concurrent resets cannot share an epoch. */
  private lock: Promise<unknown> = Promise.resolve();

  constructor(name: string, deps: Deps) {
    super(name, deps);
  }

  protected sections() {
    return { main: () => ({ topo: this.topo, retiring: this.retiring, starting: this.starting }) };
  }

  protected base() {
    return null;
  }

  protected async recover() {
    const main = (await this.journal.load())?.sections.main;
    if (!main) return;
    this.topo = main.topo;
    this.retiring = main.retiring;
    this.starting = main.starting;
    this.schedule();
  }

  protected async dispatch(method: string, args: any): Promise<unknown> {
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
    this.journal.mark("main");
    return { ok: true };
  }

  /** Start a new epoch: a fresh leader (new DO names), and retire the old one. */
  private async reset(params: unknown) {
    const { config, storage, clock } = this.deps;
    const old = this.topo;
    // The epoch is durable: after a restart, new DO names never reuse old ones.
    // (The journal holds it too; the separate key serves hosts without `write`.)
    const stored = Number((await storage.get("epoch")) ?? 0);
    const epoch = Math.max(old?.epoch ?? 0, stored) + 1;
    if (!this.journal.enabled) await storage.put("epoch", epoch);
    const leader = names.leader(names.parse(this.name).obj, epoch, config.home, 0);
    // One atomic step: fence the old epoch (its late topology updates are now
    // rejected) and owe the two messages. A leader that an earlier reset never
    // managed to start may exist all the same, so it is retired too.
    if (old?.leader.name) this.retiring.push(old.leader.name);
    if (this.starting) this.retiring.push(this.starting.leader);
    this.starting = { leader, params };
    this.topo = { epoch, version: 0, leader: { name: "", region: config.home }, copies: [] };
    this.journal.mark("main");

    const deadline = clock.now() + RESET_TIMEOUT_MS;
    for (let n = 0; this.starting; n++) {
      if (n > 0) await this.backoff(n - 1);
      await this.deliver();
      if (this.starting && clock.now() >= deadline) {
        this.schedule();
        throw new Error(`reset: epoch ${epoch} is recorded, but its leader has not answered yet; still retrying`);
      }
    }
    this.schedule();
    return { ok: true, epoch };
  }

  /** Tick only while a message is owed. */
  private schedule() {
    this.deps.setTick(this.retiring.length || this.starting ? this.deps.config.controlMs : null);
  }

  async tick(): Promise<void> {
    await this.deliver();
    this.schedule();
  }

  /** Try each owed message once. */
  private deliver(): Promise<void> {
    this.delivering ??= this.deliverOnce().finally(() => (this.delivering = null));
    return this.delivering;
  }

  private async deliverOnce() {
    const { net, config } = this.deps;
    await Promise.all(
      this.retiring.map(async (name) => {
        try {
          await net.call(config.home, name, "retire");
        } catch {
          return; // still owed
        }
        this.retiring = this.retiring.filter((n) => n !== name);
        this.journal.markSoft("main"); // lost: it is retired once more
      }),
    );
    const s = this.starting;
    if (!s) return;
    try {
      await net.call(config.home, s.leader, "init", { params: s.params });
    } catch {
      return;
    }
    if (this.starting !== s) return;
    this.starting = null;
    // The leader publishes itself too, but that message can be lost.
    const t = this.topo!;
    if (!t.leader.name) this.topo = { ...t, leader: { name: s.leader, region: config.home } };
    this.journal.mark("main");
  }
}
