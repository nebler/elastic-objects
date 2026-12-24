/** Axis 1: how does the exclusive fraction limit throughput, and when does splitting by key win? */
import { VirtualCpu } from "@rt/cpu.js";
import { Mixed } from "./objects.js";
import { save, table } from "./util.js";
import { LimitWorld, REGIONS, WEIGHTS, chooser, load, pct, r1 } from "./world.js";

const HOME = "us-east";
type Res = { ok: number; p50: number; p99: number; xp50: number; rp50: number; copies: number };

const pickOp = (x: number, u: number, v: number) => (u < x ? "incr" : v < 0.8 ? "get" : "add");

async function elastic(x: number, rate: number, warm = 5000, ms = 2000, seed = 1): Promise<Res> {
  const w = new LimitWorld(Mixed, { seed });
  return w.run(async () => {
    await w.client.reset({});
    const pick = () => ({ op: pickOp(x, w.rand(), w.rand()) });
    // Ramp, so the autoscaler is measured at steady state and not on a cold start.
    await load(w, { ms: warm, rate: (t) => rate * Math.min(1, 0.1 + t / (warm * 0.6)), pick });
    const s = await load(w, { ms, rate, pick });
    const good = s.filter((q) => q.out.ok);
    const lat = good.map((q) => q.ms);
    return {
      ok: good.length / s.length,
      p50: pct(lat, 0.5),
      p99: pct(lat, 0.99),
      xp50: pct(good.filter((q) => q.op === "incr").map((q) => q.ms), 0.5),
      rp50: pct(good.filter((q) => q.op !== "incr").map((q) => q.ms), 0.5),
      copies: w.copies().length,
    };
  });
}

/** K independent plain objects at home, one CPU each; `hot` of the ops hit one key, the rest are uniform. K = 1 is a plain Durable Object. */
async function split(k: number, hot: number, rate: number, ms = 3000, seed = 1): Promise<Res> {
  const w = new LimitWorld(Mixed, { seed });
  return w.run(async () => {
    const cpus = Array.from({ length: k }, () => new VirtualCpu(w.clock, 1000));
    const region = chooser(WEIGHTS);
    const lat: number[] = [];
    let n = 0;
    const tasks: Promise<void>[] = [];
    const end = w.clock.now() + ms;
    while (w.clock.now() < end) {
      const r = region(w.rand());
      const shard = w.rand() < hot ? 0 : Math.floor(w.rand() * k);
      const t0 = w.clock.now();
      n++;
      tasks.push(
        (async () => {
          await w.clock.sleep(w.latency.oneWayMs(r, HOME) * (1 + 0.5 * w.rand()));
          const done = await cpus[shard]!.run(1, () => true);
          await w.clock.sleep(w.latency.oneWayMs(HOME, r) * (1 + 0.5 * w.rand()));
          if (done) lat.push(w.clock.now() - t0);
        })(),
      );
      await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
    }
    await Promise.all(tasks);
    return { ok: lat.length / n, p50: pct(lat, 0.5), p99: pct(lat, 0.99), xp50: pct(lat, 0.5), rp50: pct(lat, 0.5), copies: k };
  });
}

const passes = (r: Res) => r.ok >= 0.99 && r.p99 <= 400;

/** Highest rate with ≥99% success and p99 ≤ 400 ms, to within 5%. */
async function ceiling(f: (rate: number) => Promise<Res>, guess: number, max: number): Promise<number> {
  let lo = 0;
  let hi = max;
  let t = Math.min(max, guess);
  for (let i = 0; i < 9; i++) {
    if (passes(await f(t))) lo = t;
    else hi = t;
    if (lo >= max) return max;
    if (lo > 0 && hi / lo < 1.05) break;
    t = hi === max && lo > 0 ? Math.min(max, lo * 1.3) : lo > 0 ? (lo + hi) / 2 : hi * 0.7;
  }
  return lo;
}

export async function run() {
  const MAX = 16_000;
  const xs = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1];
  const plain = await ceiling((r) => split(1, 0, r), 950, 2000);
  const sp: Record<string, number> = {};
  for (const h of [0, 0.2, 0.5, 0.8]) sp[h] = await ceiling((r) => split(8, h, r), 950 / (h + (1 - h) / 8), 9000);
  const rows = [];
  for (const x of xs) {
    const e = await ceiling((r) => elastic(x, r), Math.min(MAX, 900 / Math.max(x, 0.05)), MAX);
    rows.push({ x, elastic: Math.round(e), plain: Math.round(plain), ...Object.fromEntries(Object.entries(sp).map(([h, v]) => [`split8 hot ${h}`, Math.round(v)])) });
    console.error("ceiling", rows[rows.length - 1]);
  }
  table("Ceiling (ops/s, simulated) by exclusive fraction", rows);

  // Where elastic stops beating an 8-way split, by share of the hottest shard.
  const cross = [];
  for (const [h, v] of Object.entries(sp)) {
    const hs = Number(h) + (1 - Number(h)) / 8;
    let x = NaN;
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1]!, rows[i]!];
      if (a.elastic >= v && b.elastic < v) {
        // interpolate on 1/ceiling, which is linear in x
        const f = (1 / v - 1 / a.elastic) / (1 / b.elastic - 1 / a.elastic);
        x = a.x + f * (b.x - a.x);
      }
    }
    cross.push({ "hot key share": h, "hottest shard share": r1(hs * 100) + "%", "split ceiling": Math.round(v), "split wins above x =": r1(x * 100) + "%" });
  }
  table("Crossover: exclusive fraction above which an 8-way key split wins", cross);

  const lat = [];
  for (const x of [0, 0.05, 0.1, 0.3, 0.5, 0.8, 1]) {
    const e = await elastic(x, 500, 8000, 6000);
    const p = await split(1, 0, 500, 6000);
    lat.push({ x, "elastic p50": r1(e.p50), "elastic p99": r1(e.p99), "elastic read/merge p50": r1(e.rp50), "elastic exclusive p50": r1(e.xp50), "plain p50": r1(p.p50), "plain p99": r1(p.p99), copies: e.copies });
  }
  table("Latency at 500 ops/s from five regions (ms, simulated)", lat);
  save("a1-mix", { rows, cross, lat, regions: REGIONS });
}
