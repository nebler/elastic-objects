/**
 * npm run tune: when should the home move? Every rule on four workloads at 10/s and
 * two at 300/s, with and without copies, on seeds that the bench does not use.
 * Prints the mean latency of all calls that reach the writer, and moves per run.
 * DEMAND=even shows the price of moving too easily: there, no move helps much.
 */
import { LOADS } from "../../atlas/src/drive.js";
import { WORKLOADS } from "../../atlas/src/workloads.js";
import { type MoveRule, RULE, Single } from "./controls.js";
import { run } from "./systems.js";

/** The sweep changes one setting at a time from here. */
const START: MoveRule = { tauMs: 2000, calls: 20, gain: 0.1, cooldownMs: 5000 };
const SETS: Record<string, Partial<MoveRule>> = {
  start: {},
  "0.5 s": { tauMs: 500 },
  "5 s": { tauMs: 5000 },
  "10 s": { tauMs: 10_000 },
  "10 calls": { calls: 10 },
  "50 calls": { calls: 50 },
  "100 calls": { calls: 100 },
  "gain 5%": { gain: 0.05 },
  "gain 25% (chosen)": RULE,
  "gain 50%": { gain: 0.5 },
  "wait 1 s": { cooldownMs: 1000 },
  "wait 15 s": { cooldownMs: 15_000 },
};
const only = process.argv[2]?.split(",");
for (const [name, over] of Object.entries(SETS)) {
  if (only && !only.includes(name)) continue;
  const out: string[] = [];
  for (const l of LOADS.slice(0, 2)) {
    let [sum, runs, moves, p99, bad] = [0, 0, 0, 0, 0];
    for (const w of WORKLOADS.filter((w) => (l.rate === 10 ? ["auction", "game economy", "promo code", "credits wallet"] : ["auction", "game economy"]).includes(w.name)))
      for (const copies of [0, 1])
        for (const seed of l.rate === 10 ? [101, 102, 103] : [101]) {
          const r = await run(w, l, name, seed, new Single(seed, w, l, { move: { ...START, ...over }, copies }), false);
          sum += r.tails![w.main]!.mean;
          p99 += r.result!.main.p99;
          moves += r.moves!.length;
          bad += r.result!.verdict.broken.length;
          runs++;
        }
    out.push(`${l.rate}/s: mean ${(sum / runs).toFixed(1)} ms, p99 ${(p99 / runs).toFixed(0)} ms, ${(moves / runs).toFixed(1)} moves${bad ? `, ${bad} BROKEN` : ""}`);
  }
  console.log(`${process.env.DEMAND ?? "moves"} | ${name} | ${out.join(" | ")}`);
}
