/** Random runs against the sequential venue. `SEEDS=60` runs more. The faults: see `ALL`. */
import { expect, test } from "vitest";
import type { Mutant } from "../src/slots.js";
import { type ChaosOptions, chaos } from "./chaos.js";

const SEEDS = Number(process.env.SEEDS ?? 6);
const FROM = Number(process.env.FROM ?? 1);
/** 5% of messages or answers lost, 5% delivered twice, a crash every 0.7 s, one region cut off for a third of the run, leader moves, clocks 150 ms wrong. */
const ALL = { loss: 0.05, dup: 0.05, crashEveryMs: 700, cut: true, moveLeader: true, skewMs: 150, spans: true } satisfies Partial<ChaosOptions>;

const runs = (o: Partial<ChaosOptions>, n = SEEDS) => Array.from({ length: n }, (_, i) => ({ ...o, seed: FROM + i }));

for (const [name, o, n] of [
  ["no faults", { spans: true }, 3],
  ["every fault at once", ALL, SEEDS],
  ["only lost messages, 20%", { loss: 0.2, spans: true }, SEEDS],
  ["old messages arrive up to 5 s late, when blocks have moved on and back", { dup: 0.2, lateMs: 5000, pullEveryMs: 25, spans: true, skewMs: 150 }, SEEDS],
  ["two copies per region, one of them retired in the middle", { ...ALL, retire: true, copiesPerRegion: 2 }, SEEDS],
] as const) {
  test(`${name}: no seat sold twice, none lost, an expired hold ends once`, async () => {
    for (const run of runs(o, n)) {
      const r = await chaos(run);
      expect(r.problems, `seed ${run.seed}`).toEqual([]);
      expect(r.soldAtEnd).toBe(400);
      expect(r.moves).toBeGreaterThan(10);
      expect(r.final.expired).toBeGreaterThan(0);
      expect(r.midChecks).toBeGreaterThan(3);
    }
  });
}

/** A checker that finds nothing proves nothing: each of these mistakes must be noticed. */
const mutants: [Mutant, Partial<ChaosOptions>][] = [
  ["giver-forgets", ALL],
  ["bare-grant", ALL],
  ["late-pay", ALL],
  ["newest-write-wins", ALL],
  ["take-back", ALL],
  ["hold-twice", { dup: 0.2, lateMs: 5000, pullEveryMs: 25, spans: true, skewMs: 150 }],
  ["silent-expiry", { ...ALL, skewMs: 500, pullEveryMs: 20 }],
];
for (const [mutant, o] of mutants) {
  test(`the checker notices "${mutant}"`, async () => {
    for (let seed = 1; seed <= 12; seed++) if ((await chaos({ ...o, seed, mutant })).problems.length) return;
    throw new Error("12 seeds and nothing was noticed");
  });
}
