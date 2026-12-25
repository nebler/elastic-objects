/** The systems under test, by the names of the report. */
import { Central, CheckThenRecord, Ledger, LocalCounters, Speculative, StaticSplit } from "./baselines.js";
import { ElasticSystem } from "./elastic.js";
import { Leased } from "./leased.js";
import type { System } from "./world.js";

export type Make = (seed: number) => System | Promise<System>;

export const near = { home: "nearest" as const };
/**
 * Settings for budgets whose regions are 65 to 260 ms apart, found with the
 * `knobs` experiment: borrow for 5 s of demand instead of 1, refill at 2 s
 * instead of 0.3, copies from 2 ops/s instead of 10, and a leader that stays.
 */
export const TUNED = { escrow: { horizonMs: 5000, lowWaterMs: 2000 }, spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9 };
/** The names of the report. */
export const SYSTEMS: Record<string, Make> = {
  A: (s) => new Central(s),
  "A+": (s) => new Speculative(s),
  L: (s) => new Ledger(s),
  B: (s) => new CheckThenRecord(s),
  C: (s) => new StaticSplit(s, "oracle"),
  "C=": (s) => new StaticSplit(s, "equal"),
  D: (s) => new Leased(s),
  "D-durable": (s) => new Leased(s, { durable: true }),
  "D+": (s) => new Leased(s, { durable: true, strictTail: true }),
  "D-federate": (s) => new Leased(s, { mode: "federate" }),
  "D-queued": (s) => new Leased(s, { mode: "queued" }),
  "D-norefund": (s) => new Leased(s, { refunds: false }),
  E: (s) => new ElasticSystem(s, near),
  "E*": (s) => new ElasticSystem(s, { ...near, config: TUNED }),
  F: (s) => new LocalCounters(s),
};
