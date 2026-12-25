/**
 * tsx src/bench.ts <experiment> <shard>/<shards>     prints one JSON line per run
 * Started by run.mjs, which runs two shards side by side and writes results/<experiment>.json.
 * TRACE=burstgpt, FROM (first seed), SEEDS, RATES and ONLY (systems) narrow or widen a run.
 */
import type { Spec } from "../../allowance-bench/src/workload.js";
import { build } from "../../allowance-bench/src/workload.js";
import { REGIONS, type Options, drive } from "./drive.js";
import { inside } from "./inspect.js";
import { Elastic, SYSTEMS } from "./systems.js";

const [name = "envelope", shard = "0/1"] = process.argv.slice(2);
const [me, of] = shard.split("/").map(Number) as [number, number];
const env = (k: string, d: string) => process.env[k] ?? d;
const trace = env("TRACE", "azure-conv") as Spec["trace"];
const seeds = Array.from({ length: Number(env("SEEDS", "3")) }, (_, i) => Number(env("FROM", "1")) + i);
const rates = env("RATES", "0.1,0.3,1,3,10,30,100,300,1000,2000,5000").split(",").map(Number);
const only = process.env.ONLY?.split(",");

const FIVE = Object.fromEntries(REGIONS.map((r) => [r, 1]));
/** 80% of the demand in one region, a quarter of the time each. */
const ORDER = ["asia", "eu", "us-east", "us-west"];
const sun = (x: number) => Object.fromEntries(REGIONS.map((r) => [r, r === ORDER[Math.min(3, Math.floor(x * 4))] ? 0.8 : 0.05]));

interface Job { point: Record<string, unknown>; spec: Omit<Spec, "seed" | "trace">; opts: Options; systems: string[] }
const span = (rate: number, least: number, n: number) => Math.min(1200, Math.max(least, n / rate));

const EXPERIMENTS: Record<string, () => Job[]> = {
  /** Money to spare. Cost and latency by load, with the demand spread over five regions, and moving. */
  envelope: () =>
    (["spread", "moving"] as const).flatMap((demand) =>
      rates.map((rate) => {
        // Fewer seconds at high rates: one run is up to 80,000 requests.
        const high = rate >= 5000 ? 8 : rate >= 2000 ? 12 : 20;
        const seconds = demand === "spread" ? (rate >= 1000 ? high : span(rate, 45, 1200)) : rate >= 1000 ? 2 * high : span(rate, 120, 1200);
        return {
          point: { demand, rate },
          spec: { seconds, rate, fill: 4, ...(demand === "spread" ? { weights: FIVE } : { weightsAt: sun }) },
          // Moving demand: the switches are the point, so only the start is left out.
          opts: { warmMs: seconds * (demand === "spread" ? 400 : 100) },
          systems: ["A", "A+", "E", "E*", "E*slow", "X", "X+"],
        };
      }),
    ),
  /** Money for 90% of the demand. */
  tight: () =>
    (["spread", "moving"] as const).flatMap((demand) =>
      rates.filter((r) => r >= 1 && r <= 1000).map((rate) => {
        const seconds = rate >= 300 ? 40 : span(rate, demand === "spread" ? 60 : 120, 600);
        return { point: { demand, rate }, spec: { seconds, rate, fill: 0.9, ...(demand === "spread" ? { weights: FIVE } : { weightsAt: sun }) }, opts: {}, systems: ["A", "A+", "E*", "X", "X+"] };
      }),
    ),
};

const jobs = EXPERIMENTS[name]!()
  .flatMap((j) => j.systems.filter((s) => !only || only.includes(s)).flatMap((system) => seeds.map((seed) => ({ ...j, system, seed }))))
  // The dearest first, dealt in turn, so that shards end together.
  .sort((a, b) => b.spec.rate * b.spec.seconds - a.spec.rate * a.spec.seconds)
  .filter((_, i) => i % of === me);
for (const j of jobs) {
  const at = performance.now();
  const sys = SYSTEMS[j.system]!(j.seed);
  let [sum, n] = [0, 0];
  const watch = sys instanceof Elastic ? { everyMs: 1000, f: () => ((sum += inside(sys).copies), n++) } : undefined;
  const { m } = await drive(sys, build({ ...j.spec, seed: j.seed, trace }), { ...j.opts, watch });
  const extra = sys instanceof Elastic ? { copies: sum / n, started: inside(sys).started, moves: inside(sys).moves, unsure: sys.unsure } : {};
  console.log(JSON.stringify({ system: j.system, seed: j.seed, trace, point: j.point, m, ...extra, secs: (performance.now() - at) / 1000 }));
}
