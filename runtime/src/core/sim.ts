/**
 * Deterministic simulator: every node of an elastic object in one process,
 * on a virtual clock, with seeded latency jitter. The same seed always gives
 * the same interleaving, so a failing run can be replayed exactly
 * (FoundationDB-style). Messages are structured-cloned like real RPC.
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
}

export class SimWorld {
  readonly clock = new SimClock();
  readonly rand: Rand;
  readonly latency: Latency;
  readonly config: Config;
  readonly nodes = new Map<string, ElasticNode>();
  readonly net: Net;
  readonly client: ElasticClient;
  messages = 0;

  constructor(
    readonly def: ElasticDef,
    opts: SimOptions = {},
  ) {
    this.rand = seeded(opts.seed ?? 1);
    this.latency = new Latency(opts.latency);
    this.config = withConfig(opts.config);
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
        await this.clock.sleep(delay(from, toRegion));
        if (lost === "request") throw new Error(`sim: lost request ${method} → ${to}`);
        const res = await this.node(to).handle(method, clone(args));
        await this.clock.sleep(delay(toRegion, from));
        if (lost === "reply") throw new Error(`sim: lost reply ${method} ← ${to}`);
        return clone(res) as any;
      },
    };
    this.client = new ElasticClient({ def, net: this.net, clock: this.clock, rand: this.rand, latency: this.latency, config: this.config });
  }

  node(name: string): ElasticNode {
    let n = this.nodes.get(name);
    if (!n) {
      let ticking: number | null = null;
      let loop = false;
      const setTick = (ms: number | null) => {
        ticking = ms;
        if (ms !== null && !loop) {
          loop = true;
          void (async () => {
            while (ticking !== null) {
              await this.clock.sleep(ticking);
              // Like the DO host: a failed tick is retried next time.
              if (ticking !== null) await n!.tick?.().catch(() => {});
            }
            loop = false;
          })();
        }
      };
      const kv = new Map<string, unknown>();
      n = createNode(name, {
        storage: { get: async (k) => kv.get(k), put: async (k, v) => void kv.set(k, v) },
        def: this.def,
        net: this.net,
        clock: this.clock,
        rand: this.rand,
        latency: this.latency,
        config: this.config,
        setTick,
      });
      this.nodes.set(name, n);
    }
    return n;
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
