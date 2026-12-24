/**
 * Deterministic simulator: every node of an elastic object in one process,
 * on a virtual clock, with seeded latency jitter. The same seed always gives
 * the same interleaving, so a failing run can be replayed exactly
 * (FoundationDB-style). Messages are structured-cloned like real RPC.
 *
 * Nodes can crash. `crash(name)` drops a node's memory at that instant: calls
 * it was handling fail, its own calls and timers never continue, and a storage
 * write in flight either landed or did not. `restart(name)` builds it again
 * from its storage.
 */
import { type Clock, type Rand, seeded } from "./clock.js";
import { ElasticClient } from "./client.js";
import type { ElasticDef } from "./define.js";
import { type ElasticNode, createNode } from "./host.js";
import { type Config, type DeepPartial, type Net, clone, names, withConfig } from "./node.js";
import { Latency, type LatencyOptions } from "./regions.js";

interface Timer {
  at: number;
  seq: number;
  fire: () => void;
}

/** Virtual time. `sleep` resolves only when the simulation advances past it. */
export class SimClock implements Clock {
  t = 0;
  private seq = 0;
  private heap: Timer[] = [];

  now() {
    return this.t;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((fire) => this.push({ at: this.t + Math.max(0, ms), seq: this.seq++, fire }));
  }

  private push(x: Timer) {
    const h = this.heap;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(h[p]!, h[i]!)) break;
      [h[p], h[i]] = [h[i]!, h[p]!];
      i = p;
    }
  }

  private pop(): Timer | undefined {
    const h = this.heap;
    if (!h.length) return undefined;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < h.length && less(h[l]!, h[m]!)) m = l;
        if (r < h.length && less(h[r]!, h[m]!)) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i]!, h[m]!];
        i = m;
      }
    }
    return top;
  }

  /** Fire timers in (time, insertion) order until virtual time reaches `until`. */
  async runUntil(until: number): Promise<void> {
    for (;;) {
      await drain();
      const next = this.heap[0];
      if (!next || next.at > until) break;
      this.pop();
      this.t = next.at;
      next.fire();
    }
    this.t = Math.max(this.t, until);
  }
}

const less = (a: Timer, b: Timer) => a.at < b.at || (a.at === b.at && a.seq < b.seq);
/** Let every pending promise continuation run (one macrotask turn). */
const drain = () => new Promise<void>((r) => setImmediate(r));

export interface SimOptions {
  seed?: number;
  config?: DeepPartial<Config>;
  latency?: LatencyOptions;
  /** Max extra random delay per message, as a fraction of its latency. */
  jitter?: number;
  /**
   * Fault injection. Return "request" to lose the message before the callee
   * sees it, or "reply" to lose the answer after the callee has run (the
   * caller cannot tell the two apart: both throw). Use the world's `rand` to
   * stay deterministic.
   */
  fault?: (m: { from: string; to: string; method: string; args: unknown }) => "request" | "reply" | null | undefined;
  /** How long a storage commit takes, in virtual ms (default 2: an assumption, not a measurement). */
  storageMs?: number;
}

/** One life of a node, from start to crash. */
interface Incarnation {
  node: ElasticNode;
  alive: boolean;
  /** Fails every call the node is handling. */
  kill: Set<(e: Error) => void>;
}

/** What dead code awaits: it stops there and never runs again. */
const never = new Promise<never>(() => {});

export class SimWorld {
  readonly clock = new SimClock();
  readonly rand: Rand;
  readonly latency: Latency;
  readonly config: Config;
  /** Running nodes. A crashed node is absent until it restarts. */
  readonly nodes = new Map<string, ElasticNode>();
  readonly net: Net;
  readonly client: ElasticClient;
  messages = 0;
  crashes = 0;
  /** Storage traffic of all nodes. `rows` is what Cloudflare bills as rows written. */
  readonly storage = { commits: 0, rows: 0, chars: 0 };
  private readonly storageMs: number;
  /** Each node's disk: survives crashes. */
  private readonly disks = new Map<string, Map<string, unknown>>();
  private readonly lives = new Map<string, Incarnation>();
  private readonly down = new Set<string>();

  constructor(
    readonly def: ElasticDef,
    opts: SimOptions = {},
  ) {
    this.rand = seeded(opts.seed ?? 1);
    this.latency = new Latency(opts.latency);
    this.config = withConfig(opts.config);
    this.storageMs = opts.storageMs ?? 2;
    const jitter = opts.jitter ?? 0.5;
    const delay = (a: string, b: string) => {
      const base = this.latency.oneWayMs(a, b);
      return base + this.rand() * jitter * Math.max(base, 0.5);
    };
    this.net = {
      call: async (from, to, method, args) => {
        this.messages++;
        const toRegion = names.regionOf(to);
        const lost = opts.fault?.({ from, to, method, args });
        const msg = clone(args); // now: the sender may change its state while the message travels
        await this.clock.sleep(delay(from, toRegion));
        if (lost === "request") throw new Error(`sim: lost request ${method} → ${to}`);
        const res = clone(await this.deliver(to, method, msg));
        await this.clock.sleep(delay(toRegion, from));
        if (lost === "reply") throw new Error(`sim: lost reply ${method} ← ${to}`);
        return res as any;
      },
    };
    this.client = new ElasticClient({ def, net: this.net, clock: this.clock, rand: this.rand, latency: this.latency, config: this.config });
  }

  /** Run a message on its node. Throws if the node is down, or crashes before it answers. */
  private deliver(name: string, method: string, args: unknown): Promise<unknown> {
    if (this.down.has(name)) return Promise.reject(new Error(`sim: ${name} is down`));
    const node = this.node(name);
    const { kill } = this.lives.get(name)!;
    return new Promise((resolve, reject) => {
      kill.add(reject);
      node.handle(method, args).then(resolve, reject).finally(() => kill.delete(reject));
    });
  }

  /**
   * Crash a node now. Its memory is gone; its storage stays. It is down until
   * `restart(name)`, or for `downMs` if given (0 restarts it at once, like an
   * eviction). Calls to it fail meanwhile.
   */
  crash(name: string, downMs?: number): void {
    const life = this.lives.get(name);
    if (!life) throw new Error(`sim: ${name} is not running`);
    this.crashes++;
    life.alive = false;
    this.lives.delete(name);
    this.nodes.delete(name);
    this.down.add(name);
    for (const reject of life.kill) reject(new Error(`sim: ${name} crashed`));
    if (downMs === undefined) return;
    if (downMs === 0) this.restart(name);
    else void this.clock.sleep(downMs).then(() => this.restart(name));
  }

  /** Bring a crashed node back: it recovers from storage and resumes its timers and retries. */
  restart(name: string): void {
    if (!this.down.delete(name)) return;
    // The platform would do this with the node's alarm, or its next message.
    void this.node(name).wake?.().catch(() => {});
  }

  isDown(name: string): boolean {
    return this.down.has(name);
  }

  /** The running node called `name`, created on first use like a Durable Object. */
  node(name: string): ElasticNode {
    if (this.down.has(name)) throw new Error(`sim: ${name} is down`);
    const running = this.nodes.get(name);
    if (running) return running;

    const life: Incarnation = { node: null as any, alive: true, kill: new Set() };
    /** Code of a crashed node must not run on: whatever it awaits never comes. */
    const mine = <T>(p: Promise<T>): Promise<T> =>
      p.then(
        (v) => (life.alive ? v : never),
        (e) => (life.alive ? Promise.reject(e) : never),
      );
    const clock: Clock = { now: () => this.clock.now(), sleep: (ms) => mine(this.clock.sleep(ms)) };

    let ticking: number | null = null;
    let loop = false;
    const setTick = (ms: number | null) => {
      ticking = ms;
      if (ms !== null && !loop) {
        loop = true;
        void (async () => {
          while (ticking !== null) {
            await clock.sleep(ticking);
            // Like the DO host: a failed tick is retried next time.
            if (ticking !== null) await life.node.tick?.().catch(() => {});
          }
          loop = false;
        })();
      }
    };

    let disk = this.disks.get(name);
    if (!disk) this.disks.set(name, (disk = new Map()));
    const kv = disk;
    /** Atomic. A crash during the write leaves all of it or none, at random. */
    const write = async (rows: Record<string, unknown>) => {
      const copy = clone(rows);
      const landsAt = this.rand() * this.storageMs;
      await clock.sleep(landsAt);
      for (const [k, v] of Object.entries(copy)) v === undefined ? kv.delete(k) : kv.set(k, v);
      this.storage.commits++;
      this.storage.rows += Object.keys(copy).length;
      for (const v of Object.values(copy) as any[]) this.storage.chars += v?.data?.length ?? 0;
      await clock.sleep(this.storageMs - landsAt);
    };

    life.node = createNode(name, {
      storage: { get: async (k) => clone(kv.get(k)), put: (k, v) => write({ [k]: v }), write },
      def: this.def,
      net: { call: (from, to, method, args) => (life.alive ? mine(this.net.call(from, to, method, args)) : never) },
      clock,
      rand: this.rand,
      latency: this.latency,
      config: this.config,
      setTick,
      fatal: () => life.alive && this.crash(name, 0),
    });
    this.lives.set(name, life);
    this.nodes.set(name, life.node);
    return life.node;
  }

  /** Advance virtual time by `ms`, running everything that becomes due. */
  advance(ms: number): Promise<void> {
    return this.clock.runUntil(this.clock.t + ms);
  }

  /** Run `fn` to completion while the clock advances underneath it. */
  async run<T>(fn: () => Promise<T>, maxMs = 600_000): Promise<T> {
    let done = false;
    let value: T;
    let error: unknown;
    fn().then(
      (v) => ((done = true), (value = v)),
      (e) => ((done = true), (error = e)),
    );
    const deadline = this.clock.t + maxMs;
    while (!done && this.clock.t < deadline) await this.clock.runUntil(Math.min(deadline, this.clock.t + 10));
    if (!done) throw new Error(`simulation did not finish within ${maxMs} virtual ms`);
    if (error) throw error;
    return value!;
  }
}
