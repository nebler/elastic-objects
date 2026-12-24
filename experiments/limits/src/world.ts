/**
 * The runtime's own simulator with the knobs the limit experiments need:
 * partitions, duplicated messages, crashes, clock skew, slow regions,
 * bandwidth and per-message accounting. Everything is done by wrapping
 * `SimWorld.net` and `SimWorld.node`; the runtime is not modified.
 */
import { serialize } from "node:v8";
import { ElasticClient } from "@rt/client.js";
import type { Clock } from "@rt/clock.js";
import { Copy } from "@rt/copy.js";
import type { ElasticDef } from "@rt/define.js";
import { Leader } from "@rt/leader.js";
import { type Net, type Outcome, names } from "@rt/node.js";
import { type SimClock, SimWorld, type SimOptions } from "@rt/sim.js";

export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
/** Client weights per region, the same as experiments/simulation. */
export const WEIGHTS: Record<string, number> = { "us-east": 0.35, "us-west": 0.15, eu: 0.3, asia: 0.15, sa: 0.05 };
export const UNIFORM: Record<string, number> = Object.fromEntries(REGIONS.map((r) => [r, 1]));

export interface Msg {
  from: string;
  to: string;
  method: string;
  args: any;
}

export interface LimitOptions extends SimOptions {
  /** Added to the clock of every node in a region (not to clients). */
  skewMs?: Record<string, number>;
  /** Adds bytes / bandwidth to every cross-region message. The stock simulator has infinite bandwidth. */
  bandwidthMBps?: number;
  /** Return a delay to deliver the request a second time that much later. */
  dup?: (m: Msg) => number | null | undefined;
  /** How long a call into a partition takes to fail. Infinity: it hangs until the partition heals. */
  timeoutMs?: number;
  /** Count serialized bytes per method (costs CPU). */
  bytes?: boolean;
  /** Share another world's clock, to run two objects side by side. */
  clock?: SimClock;
}

export class LimitWorld extends SimWorld {
  /** Regions currently cut off from every other region. */
  readonly cut = new Set<string>();
  /** region -> extra one-way ms on every message in or out of it. */
  readonly slow = new Map<string, number>();
  readonly byMethod: Record<string, { n: number; cross: number; bytes: number; crossBytes: number }> = {};
  readonly clients: Record<string, ElasticClient>;
  private inc = new Map<string, number>();

  constructor(def: ElasticDef, private lo: LimitOptions = {}) {
    super(def, lo);
    if (lo.clock) (this as any).clock = lo.clock;
    const inner = this.net;
    const wrapped: Net = { call: (from, to, method, args) => this.send(inner, { from, to, method, args }) as any };
    (this as any).net = wrapped;
    // One router per region, and its topology fetch pays that region's latency
    // (the stock client always claims to call from the directory's own region).
    this.clients = {};
    for (const r of REGIONS) {
      const net: Net = { call: (from, to, m, a) => wrapped.call(m === "topology" ? r : from, to, m, a) };
      this.clients[r] = new ElasticClient({ def, net, clock: this.clock, rand: this.rand, latency: this.latency, config: this.config });
    }
    (this as any).client = new ElasticClient({ def, net: wrapped, clock: this.clock, rand: this.rand, latency: this.latency, config: this.config });
  }

  private blocked(a: string, b: string) {
    return a !== b && (this.cut.has(a) || this.cut.has(b));
  }

  private async lost(a: string, b: string, why: string): Promise<never> {
    const t = this.lo.timeoutMs ?? 1000;
    if (Number.isFinite(t)) await this.clock.sleep(t);
    else while (this.blocked(a, b)) await this.clock.sleep(50);
    throw new Error(`partition: ${why}`);
  }

  private async send(inner: Net, m: Msg): Promise<unknown> {
    const there = names.regionOf(m.to);
    const cross = m.from !== there;
    const s = (this.byMethod[m.method] ??= { n: 0, cross: 0, bytes: 0, crossBytes: 0 });
    s.n++;
    if (cross) s.cross++;
    if (this.blocked(m.from, there)) return this.lost(m.from, there, `${m.method} → ${m.to}`);
    const leg = async (v: unknown) => {
      let ms = Math.max(this.slow.get(m.from) ?? 0, this.slow.get(there) ?? 0) * (cross ? 1 : 0);
      if (this.lo.bytes || this.lo.bandwidthMBps) {
        const b = serialize(v ?? null).length;
        s.bytes += b;
        if (cross) s.crossBytes += b;
        if (cross && this.lo.bandwidthMBps) ms += b / (this.lo.bandwidthMBps * 1000);
      }
      if (ms > 0) await this.clock.sleep(ms);
    };
    await leg(m.args);
    const again = this.lo.dup?.(m);
    if (again !== null && again !== undefined) {
      const args = structuredClone(m.args);
      void this.clock.sleep(again).then(() => inner.call(m.from, m.to, m.method, args)).catch(() => {});
    }
    const before = this.inc.get(m.to) ?? 0;
    const res = await inner.call(m.from, m.to, m.method, m.args);
    if ((this.inc.get(m.to) ?? 0) !== before) throw new Error(`crash: ${m.to} died before replying to ${m.method}`);
    if (this.blocked(m.from, there)) return this.lost(there, m.from, `reply ${m.method} ← ${m.to}`);
    await leg(res);
    return res;
  }

  override node(name: string) {
    if (this.nodes.has(name)) return super.node(name);
    const self = this as any;
    const [net, clock] = [this.net, this.clock as Clock];
    const my = this.inc.get(name) ?? 0;
    const alive = () => (this.inc.get(name) ?? 0) === my;
    const skew = this.lo.skewMs?.[names.regionOf(name)] ?? 0;
    self.net = {
      call: async (f: string, t: string, m: string, a: unknown) => {
        if (!alive()) return new Promise(() => {}); // a dead process sends nothing
        const r = await net.call(f, t, m, a);
        return alive() ? r : new Promise(() => {});
      },
    };
    try {
      const n = super.node(name) as any;
      if (skew && n.deps) {
        // deps may be a view over the host's object: patch whichever level owns the clock
        const owner = Object.hasOwn(n.deps, "clock") ? n.deps : Object.getPrototypeOf(n.deps);
        owner.clock = { now: () => clock.now() + skew, sleep: (ms: number) => clock.sleep(ms) };
      }
      return n;
    } finally {
      self.net = net;
    }
  }

  /** Crash a node. With the runtime's own crash support it recovers from storage after `downMs`; older runtimes come back blank. */
  kill(name: string, downMs: number) {
    const native = (this as any).crash as undefined | ((n: string, ms?: number) => void);
    if (native) return native.call(this, name, Number.isFinite(downMs) ? downMs : undefined);
    this.inc.set(name, (this.inc.get(name) ?? 0) + 1);
    (this.nodes as Map<string, unknown>).delete(name);
  }

  leader(): Leader {
    const live = [...this.nodes.values()].filter((x): x is Leader => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired);
    return live[live.length - 1]!;
  }

  leaders(): Leader[] {
    return [...this.nodes.values()].filter((x): x is Leader => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired);
  }

  copies(region?: string): Copy[] {
    return [...this.nodes.values()].filter(
      (x): x is Copy => x instanceof Copy && !(x as any).retired && (x as any).ready && (!region || x.region === region),
    );
  }

  events(kind?: string) {
    return ((this.leader() as any).events.all() as { t: number; kind: string; region: string; detail: string }[]).filter((e) => !kind || e.kind === kind);
  }

  call(region: string, op: string, args: unknown = {}): Promise<Outcome> {
    return this.clients[region]!.call(region, op, args).catch((e) => ({ ok: false, reason: "error", detail: `threw: ${e}` }) as Outcome);
  }

  count(...methods: string[]) {
    return methods.reduce((s, m) => s + (this.byMethod[m]?.n ?? 0), 0);
  }
}

export interface Sample {
  op: string;
  region: string;
  start: number;
  ms: number;
  out: Outcome;
}

export interface LoadSpec {
  ms: number;
  rate: number | ((t: number) => number);
  weights?: Record<string, number> | ((t: number) => Record<string, number>);
  pick: (i: number, region: string) => { op: string; args?: unknown };
  sink?: (s: Sample) => void;
}

export function chooser(weights: Record<string, number>) {
  const es = Object.entries(weights).filter(([, w]) => w > 0);
  const tot = es.reduce((s, [, w]) => s + w, 0);
  return (u: number) => {
    let x = u * tot;
    for (const [r, w] of es) if ((x -= w) < 0) return r;
    return es[es.length - 1]![0];
  };
}

/** Open-loop Poisson load. Returns every sample once all calls have finished. */
export async function load(w: LimitWorld, spec: LoadSpec): Promise<Sample[]> {
  const t0 = w.clock.now();
  const out: Sample[] = [];
  const tasks: Promise<void>[] = [];
  for (let i = 0; ; i++) {
    const t = w.clock.now() - t0;
    if (t >= spec.ms) break;
    const rate = typeof spec.rate === "function" ? spec.rate(t) : spec.rate;
    if (rate <= 0) {
      await w.clock.sleep(10);
      continue;
    }
    const weights = typeof spec.weights === "function" ? spec.weights(t) : (spec.weights ?? WEIGHTS);
    const region = chooser(weights)(w.rand());
    const { op, args } = spec.pick(i, region);
    const start = w.clock.now();
    tasks.push(
      w.call(region, op, args ?? {}).then((o) => {
        const s = { op, region, start: start - t0, ms: w.clock.now() - start, out: o };
        out.push(s);
        spec.sink?.(s);
      }),
    );
    await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
  }
  await Promise.all(tasks);
  return out;
}

export const pct = (xs: number[], p: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
export const r1 = (x: number) => Math.round(x * 10) / 10;
export const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
