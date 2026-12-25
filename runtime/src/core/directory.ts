/**
 * The directory: a stable DO in the home region that maps the object to its
 * current topology (leader + copies). Routers ask it once, when they first meet
 * an object, and after that learn of changes from the answers to their ops.
 *
 * It decides which objects exist. `create` makes one unless it is there
 * already, `destroy` removes it, `reset` does both.
 *
 * It is also the fence for leadership: a topology is accepted only if it is
 * newer (epoch, then leader generation, then version) than the one it holds,
 * so a sealed or reset leader can never point routers back at itself.
 *
 * Everything it knows is durable, including an outbox of control messages a
 * reset still owes (`retire` to the old leader, `init` to the new one). They
 * are idempotent and are resent until acknowledged, across restarts.
 */
import { firstState } from "./create.js";
import { DurableNode } from "./durable.js";
import { ElasticError } from "./errors.js";
import { detach } from "./guard.js";
import { type Deps, type Topology, names, newer } from "./node.js";

/** How often and for how long `destroy` asks nodes to stop before it reports the ones that did not confirm. */
const STOP_ROUNDS = 3;
/** What a leader needs on top of a round trip to ask its copies to stop. */
const STOP_MS = 2000;
/** How long `create` and `reset` wait for the new leader before reporting that they are still trying. */
const RESET_TIMEOUT_MS = 10_000;

export class Directory extends DurableNode {
  private topo: Topology | null = null;
  private retiring: string[] = [];
  private starting: { leader: string; params: unknown } | null = null;
  private delivering: Promise<void> | null = null;
  /** Nodes of a destroyed object that have not confirmed that they stopped, by the leader that asked them. */
  private silent = new Map<string, string[]>();
  /** Lifecycle changes run one at a time: two resets cannot share an epoch, and two creators make one object. */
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
      case "create": return this.locked(() => this.create(args.params));
      case "reset": return this.locked(() => this.reset(args.params));
      case "destroy": return this.locked(() => this.destroy(args?.epoch));
      default: throw new Error(`directory: unknown method ${method}`);
    }
  }

  private locked<T>(f: () => Promise<T>): Promise<T> {
    const run = this.lock.then(f);
    this.lock = run.catch(() => {});
    return run;
  }

  private setTopology(t: Topology) {
    const cur = this.topo;
    // A leader that wakes up sends what it last published, to learn whether it still leads.
    if (cur && cur.epoch === t.epoch && cur.version === t.version && cur.leader.name === t.leader.name) return { ok: true };
    if (!newer(t, cur)) return { ok: false, current: cur };
    this.topo = t;
    this.journal.mark("main");
    return { ok: true };
  }

  /** Make the object unless it exists. Calling it again, or twice at once, changes nothing. */
  private async create(params: unknown) {
    if (this.topo && !this.topo.destroyed) {
      if (this.starting) await this.started(this.topo.epoch); // an earlier creator gave up waiting
      return { created: false, epoch: this.topo.epoch };
    }
    return { created: true, ...(await this.reset(params)) };
  }

  /**
   * Remove the object. Its nodes keep only a tombstone, and so does the
   * directory: the epoch number, which fences late messages of the old nodes.
   * `epoch` is the life the caller means: a `destroy` that was delayed on its
   * way must not hit an object that was made again since.
   *
   * First nobody new finds the object, then its leader and copies stop, and
   * then we answer. So no call is acknowledged after that, except by the nodes
   * in `silent`: they could not be reached, and may go on until they can.
   *
   * It is the leader that stops the copies. If it does not answer, we ask the
   * copies we know of ourselves; one that it started just now is not among them.
   */
  private async destroy(epoch?: number) {
    if (!this.topo || this.topo.destroyed) return { destroyed: false, silent: [...this.retiring] };
    if (epoch !== undefined && epoch !== this.topo.epoch) return { destroyed: false, silent: [] };
    const owed = new Set([...(this.topo.leader.name ? [this.topo.leader.name] : []), ...(this.starting ? [this.starting.leader] : [])]);
    this.retiring.push(...owed);
    const running = new Set(this.topo.copies.map((c) => c.name));
    const stop = (name: string) => this.send(name, "stop").then(() => running.delete(name), () => {});
    this.starting = null;
    this.topo = { epoch: this.topo.epoch + 1, version: 0, leader: { name: "", region: this.region }, copies: [], destroyed: true };
    this.journal.tombstone();
    this.schedule(); // from here on it happens, whether or not anybody waits
    let silent: string[] = [];
    for (let n = 0; n < STOP_ROUNDS; n++) {
      if (n > 0) await this.backoff(n);
      const leaderless = n > 0 && [...owed].some((l) => this.retiring.includes(l));
      await Promise.all([this.deliver(), ...(leaderless ? [...running].map(stop) : [])]);
      silent = [...new Set([...owed].flatMap((l) => (this.retiring.includes(l) ? [l, ...running] : (this.silent.get(l) ?? []))))];
      if (!silent.length) break;
      for (const l of owed) if (n < STOP_ROUNDS - 1 && !this.retiring.includes(l) && this.silent.has(l)) this.retiring.push(l);
    }
    for (const l of owed) this.silent.delete(l);
    this.schedule();
    return { destroyed: true, silent };
  }

  /** Start a new epoch: a fresh leader (new DO names), and retire the old one. */
  private async reset(params: unknown) {
    const { config, storage } = this.deps;
    firstState(this.schema, params); // throws now, while the old object is still there
    params = detach(params);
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
    await this.started(epoch);
    return { ok: true, epoch };
  }

  /** Deliver what is owed until the new leader has answered. */
  private async started(epoch: number) {
    const { clock } = this.deps;
    const deadline = clock.now() + RESET_TIMEOUT_MS;
    for (let n = 0; this.starting; n++) {
      if (n > 0) await this.backoff(n - 1);
      await this.deliver();
      if (this.starting && clock.now() >= deadline) {
        this.schedule();
        throw new ElasticError("unreachable", `epoch ${epoch} is recorded, but its leader has not answered yet; still retrying`, "unknown");
      }
    }
    this.schedule();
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
    const { config } = this.deps;
    const s = this.starting;
    const retire = this.retiring.map(async (name) => {
      let silent: string[];
      try {
        ({ silent = [] } = await this.send<{ silent?: string[] }>(name, "retire", undefined, { ms: config.rpcTimeoutMs + STOP_MS }));
      } catch {
        return; // still owed
      }
      if (silent.length && this.topo?.destroyed) this.silent.set(name, silent);
      else this.silent.delete(name);
      this.retiring = this.retiring.filter((n) => n !== name);
      this.journal.markSoft("main"); // lost: it is retired once more
    });
    const init = async () => {
      if (!s) return;
      try {
        await this.send(s.leader, "init", { params: s.params });
      } catch {
        return;
      }
      if (this.starting !== s) return;
      this.starting = null;
      // The leader publishes itself too, but that message can be lost.
      const t = this.topo!;
      if (!t.leader.name) this.topo = { ...t, leader: { name: s.leader, region: config.home } };
      this.journal.mark("main");
    };
    // Side by side: an old leader that does not answer must not delay the new one.
    await Promise.all([...retire, init()]);
  }
}
