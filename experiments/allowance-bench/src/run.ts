/**
 * tsx src/run.ts <experiment...|all>     writes results/<experiment>.json
 *
 * Every row is simulated in virtual time. SEEDS=n (default 3; `hot` was run with 5) sets the repeats.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { CheckThenRecord, LocalCounters, StaticSplit } from "./baselines.js";
import { type Metrics, type Options, drive } from "./drive.js";
import { ElasticSystem } from "./elastic.js";
import { Leased } from "./leased.js";
import { type Make, SYSTEMS, TUNED, near } from "./systems.js";
import { REGIONS } from "./world.js";
import { type Spec, WEIGHTS, build } from "./workload.js";

const SEEDS = Number(process.env.SEEDS ?? 3);

const MAIN = ["A", "A+", "L", "B", "C", "C=", "D", "D-durable", "D+", "E", "E*", "F"];
const FEW = ["A", "C", "C=", "D", "D-durable", "D+", "E", "E*"];
const pick = (...names: string[]) => Object.fromEntries(names.map((n) => [n, SYSTEMS[n]!]));

interface Row {
  system: string;
  seed: number;
  point: Record<string, unknown>;
  m: Metrics;
  extra?: unknown;
}

async function sweep(points: { point: Record<string, unknown>; spec: Omit<Spec, "seed">; opts?: Options; systems?: Record<string, Make> }[], systems: Record<string, Make>, seeds = SEEDS) {
  const rows: Row[] = [];
  for (const p of points)
    for (const [name, make] of Object.entries(p.systems ?? systems)) {
      const t = performance.now();
      const ms: Metrics[] = [];
      for (let seed = 1; seed <= seeds; seed++) {
        const w = build({ ...p.spec, seed });
        const sys = await make(seed);
        const { metrics } = await drive(sys, w, p.opts);
        ms.push(metrics);
        rows.push({ system: name, seed, point: p.point, m: metrics, ...(sys instanceof ElasticSystem && sys.unsure ? { extra: { unsure: sys.unsure } } : {}) });
      }
      const mid = (f: (m: Metrics) => number) => ms.map(f).sort((x, y) => x - y)[Math.floor(ms.length / 2)]!;
      console.log(
        JSON.stringify(p.point), name.padEnd(10), `p50 ${mid((m) => m.p50).toFixed(1)} p99 ${mid((m) => m.p99).toFixed(0)}`, `avoid ${(100 * mid((m) => m.avoidableShare)).toFixed(2)}%`,
        `over ${(100 * mid((m) => m.overspend)).toFixed(2)}%`, `used ${(100 * mid((m) => m.used)).toFixed(1)}%`, `msg ${mid((m) => m.messages).toFixed(2)} rows ${mid((m) => m.rows).toFixed(2)} $/M ${mid((m) => m.dollarsPerMillion.total).toFixed(2)}`,
        `(${((performance.now() - t) / 1000).toFixed(0)} s)`,
      );
    }
  return rows;
}

/** Long enough for about 1,500 requests, within limits. */
const secs = (rate: number, n = 1500) => Math.min(1200, Math.max(60, n / rate));

const EXPERIMENTS: Record<string, () => Promise<unknown>> = {
  /** A shared budget that never runs out, five regions. Budgets do not affect each other, so more seeds stand for more budgets. */
  hot: async () => {
    const { product } = await import("./product.js");
    const all = { ...SYSTEMS, "P*": ((s) => new ElasticSystem(s, { ...near, dialect: product, config: TUNED })) as Make };
    return sweep((["azure-conv", "burstgpt"] as const).map((trace) => ({ point: { trace }, spec: { seconds: 75, rate: 50, fill: 1.3, trace }, opts: { warmMs: 15_000 } })), all);
  },
  /** The same, with money for 70% of the demand. */
  exhaust: () => sweep((["azure-conv", "burstgpt"] as const).map((trace) => ({ point: { trace }, spec: { seconds: 60, rate: 50, fill: 0.7, trace } })), pick(...MAIN, "D-federate", "D-norefund")),
  estimates: () => sweep((["exact", "bound", "guess"] as const).map((estimate) => ({ point: { estimate }, spec: { seconds: 60, rate: 50, fill: 0.7, estimate } })), pick("A", "A+", "B", "C", "D", "D-durable", "D+", "D-norefund", "E", "E*", "F")),
  /** 200 budgets, one request a minute each, 1% of them from another region. */
  cold: () =>
    sweep([{ point: {}, spec: { seconds: 600, rate: 1 / 60, budgets: 200, roam: 0.01, units: 20_000 } }], {
      ...pick(...MAIN),
      "E-shipped": (s) => new ElasticSystem(s, { home: "us-east" }),
    }, Math.min(SEEDS, 3)),
  /** The busy region moves every 40 seconds. */
  sun: () => {
    const order = ["asia", "eu", "us-east", "us-west"];
    const weightsAt = (x: number) => Object.fromEntries(REGIONS.map((r) => [r, r === order[Math.min(3, Math.floor(x * 4))] ? 0.8 : 0.05]));
    return sweep([1.3, 0.9].map((fill) => ({ point: { fill }, spec: { seconds: 160, rate: 40, fill, weightsAt } })), pick("A", "C", "C=", "D", "D-durable", "D+", "E", "E*", "F"));
  },
  /** Ten times the load arrives when little is left, and refused callers come back three times. */
  herd: () =>
    sweep([{ point: {}, spec: { seconds: 60, rate: 20, fill: 0.3, rateAt: (ms) => (ms < 30_000 ? 1 : 10) }, opts: { retries: { times: 3, gapMs: 1000 } } }], pick(...MAIN, "D-federate")),
  partition: () =>
    sweep(
      ["eu", "us-east"].flatMap((region) => [1.3, 0.9].map((fill) => ({ point: { region, fill }, spec: { seconds: 90, rate: 50, fill }, opts: { partition: { region, from: 30_000, to: 60_000 } } }))),
      pick("A", "C", "C=", "D", "D-durable", "D+", "E", "E*", "F"),
    ),
  /** Latency and cost by number of regions and by rate, with money to spare. */
  "grid-rate": () => {
    const points = [1, 2, 3, 5].flatMap((k) =>
      [0.1, 1, 5, 20, 100, 500].map((rate) => ({
        point: { regions: k, rate },
        spec: { seconds: secs(rate), rate, fill: 4, weights: Object.fromEntries(["us-east", "eu", "asia", "us-west", "sa"].slice(0, k).map((r) => [r, 1])) },
        opts: { warmMs: Math.min(20_000, secs(rate) * 300) },
      })),
    );
    return sweep(points, pick("A", "C", "D", "D-durable", "D+", "E", "E*"), Math.min(3, SEEDS));
  },
  /** One object does about 1,000 operations a second here, and a request is two of them. */
  ceiling: () =>
    sweep(
      [1, 5].flatMap((k) =>
        [250, 500, 1000, 2000].map((rate) => ({
          point: { regions: k, rate },
          spec: { seconds: 25, rate, fill: 4, weights: Object.fromEntries(["us-east", "eu", "asia", "us-west", "sa"].slice(0, k).map((r) => [r, 1])) },
          opts: { warmMs: 10_000 },
        })),
      ),
      pick("A", "C", "D+", "E*"),
      1,
    ),
  /** A region is cut off for 30 s: what its own callers get meanwhile, and how long it takes to recover. */
  recovery: async () => {
    const out = [];
    const [from, to] = [30_000, 60_000];
    for (const region of ["eu", "us-east"])
      for (const [system, make] of Object.entries(pick("A", "C", "D+", "E", "E*", "F")))
        for (let seed = 1; seed <= SEEDS; seed++) {
          const w = build({ seed, seconds: 90, rate: 50, fill: 1.3 });
          const sys = await make(seed);
          const { attempts } = await drive(sys, w, { partition: { region, from, to }, log: true });
          const share = (f: (a: (typeof attempts)[0]) => boolean) => {
            const xs = attempts.filter((a) => a.t0 >= from && a.t0 < to && f(a));
            return xs.filter((a) => a.verdict === "ok").length / Math.max(1, xs.length);
          };
          const bad = attempts.filter((a) => a.t0 < to + 30_000 && a.t1 > from && a.verdict !== "ok");
          const slow = attempts.filter((a) => a.t0 >= to && a.t1 - a.t0 > 500);
          const inside = attempts.filter((a) => a.r.region === region && a.t0 >= from && a.verdict !== "ok");
          out.push({
            system, region, seed, home: w.budgets[0]!.home,
            servedInside: share((a) => a.r.region === region), servedOutside: share((a) => a.r.region !== region),
            /** From the cut to the first request of the cut region that was turned away. */
            holdsOutMs: inside.length ? Math.min(...inside.map((a) => a.t1)) - from : null,
            /** From the healing to the last answer that was not a yes, and to the last yes slower than 500 ms. */
            lastFailureMs: Math.max(0, ...bad.map((a) => a.t1 - to)), lastSlowMs: Math.max(0, ...slow.map((a) => a.t1 - to)),
            unsure: sys instanceof ElasticSystem ? sys.unsure : 0,
          });
          console.log(JSON.stringify(out.at(-1)));
        }
    return out;
  },
  /** Refusals and latency by size of the budget, with one and a half times as much demand. */
  "grid-size": () => {
    const mean = 64;
    const points = [5, 50, 200].flatMap((rate) =>
      [1, 3, 10, 30, 100].filter((s) => s * rate <= 6000).map((s) => ({ point: { rate, seconds: s, units: Math.round(s * rate * mean) }, spec: { seconds: Math.max(10, 1.5 * s), rate, units: Math.round(s * rate * mean) } })),
    );
    return sweep(points, pick(...FEW), Math.min(3, SEEDS));
  },
  /** How wrong may a static split be? A share x of all traffic moves from us-east and eu to asia after the split was made. */
  forecast: () =>
    sweep(
      [0, 0.02, 0.05, 0.1, 0.2, 0.4].map((x) => ({
        point: { moved: x },
        spec: { seconds: 60, rate: 50, fill: 1.05, weights: { ...WEIGHTS, "us-east": 0.35 - x / 2, eu: 0.3 - x / 2, asia: 0.15 + x } },
      })),
      { ...pick("A", "D+", "E", "E*"), "C-forecast": (s) => new StaticSplit(s, WEIGHTS) },
    ),
  /** The knobs of each approach. */
  knobs: () =>
    sweep([{ point: {}, spec: { seconds: 60, rate: 50, fill: 0.9 } }], {
      ...Object.fromEntries([0.2, 1, 5, 20].map((b) => [`D lease ${b} s`, ((s) => new Leased(s, { batchSec: b, lowSec: 0.4 * b })) as Make])),
      "D lease 5 s, no prefetch": (s) => new Leased(s, { lowSec: 0 }),
      E: SYSTEMS.E!,
      ...Object.fromEntries([1, 2, 5, 20].map((h) => [`E share ${h} s`, ((s) => new ElasticSystem(s, { ...near, config: { ...TUNED, escrow: { horizonMs: h * 1000, lowWaterMs: h * 400 } } })) as Make])),
      "E* with leader moves": (s) => new ElasticSystem(s, { ...near, config: { ...TUNED, leaderMinOpsPerSec: 2 } }),
      "E* gossip 500 ms": (s) => new ElasticSystem(s, { ...near, config: { ...TUNED, gossipMs: 500 } }),
      ...Object.fromEntries([1, 5, 60].map((t) => [`B ${t} s`, ((s) => new CheckThenRecord(s, t * 1000)) as Make])),
      ...Object.fromEntries([0.1, 1, 10].map((t) => [`F ${t} s`, ((s) => new LocalCounters(s, t * 1000)) as Make])),
    }),
  /** What a budget costs when nobody uses it: one request, then ten minutes of nothing. */
  idle: async () => {
    const out = [];
    for (const [system, make] of Object.entries(pick("A", "L", "D", "E", "F"))) {
      const sys = await make(1);
      const w = build({ seed: 1, seconds: 600, rate: 1 / 600, units: 20_000 });
      w.requests = w.requests.slice(0, 1);
      const t = sys.clock.t;
      const { metrics } = await drive(sys, w);
      const a = sys.usage();
      await sys.clock.runUntil(t + 1_200_000);
      const b = sys.usage();
      out.push({ system, one: metrics.usage, created: { rows: a.rows - metrics.usage.rows, messages: a.messages - metrics.usage.messages }, idle: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v - a[k as keyof typeof a]])) });
      console.log(JSON.stringify(out.at(-1)));
    }
    return out;
  },
};

const want = process.argv.slice(2);
mkdirSync("results", { recursive: true });
for (const name of want.includes("all") ? Object.keys(EXPERIMENTS) : want) {
  const f = EXPERIMENTS[name];
  if (!f) throw new Error(`unknown experiment ${name}; there are ${Object.keys(EXPERIMENTS).join(", ")}`);
  console.log(`== ${name}`);
  const rows = await f();
  writeFileSync(`results/${name}.json`, `${JSON.stringify({ kind: "simulated", seeds: SEEDS, rows }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(6)) : v))}\n`);
}
