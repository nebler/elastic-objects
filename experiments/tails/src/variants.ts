/** Every policy that was tried, as settings of the patched runtime (patches/experiment.patch). */
import { ElasticSystem } from "@bench/elastic.js";
import { SYSTEMS, TUNED, near } from "@bench/systems.js";
import type { System } from "@bench/world.js";

/** Settings of the benchmark's E*: borrow for 5 s, refill at 2 s, copies from 2 operations/s, the leader stays. */
const star = { ...TUNED.escrow };
export interface Variant {
  /** What it changes, in a few words. */
  what: string;
  escrow?: Record<string, unknown>;
  config?: Record<string, unknown>;
  base: "E" | "E*" | "other";
  /** Borrows travel as fast as to the nearest region that has a copy: a bound for lending between copies. */
  peers?: boolean;
  /** Run on the runtime with patches/runtime.patch instead of the experiment's. */
  rec?: true;
}
const S = (what: string, escrow: Variant["escrow"], more: Partial<Variant> = {}): Variant => ({ what, escrow, base: "E*", ...more });
const D = (what: string, escrow: Variant["escrow"], more: Partial<Variant> = {}): Variant => ({ what, escrow, base: "E", ...more });

const FULL = { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3, scarceMs: 300, tellNone: true };

export const VARIANTS: Record<string, Variant> = {
  A: { what: "central check", base: "other" },
  D: { what: "ThrottleKit leases", base: "other" },
  "D+": { what: "leases, durable, asks the center when refused", base: "other" },
  "E*": S("the benchmark's tuned settings", {}),
  // one change each, on E*
  puts: S("refunds travel with the borrow", { putsTravel: true }),
  hedge: S("send a slow borrow twice", { hedge: 1.5 }),
  boost: S("double the loan when somebody waited", { boost: true }),
  memory: S("size shares by the last 20 s", { memoryMs: 20_000 }),
  peak: S("... and keep the busiest second for 3 trips", { memoryMs: 20_000, leads: 3 }),
  early: S("refill at 4 s instead of 2 s, borrow 10 s", { lowWaterMs: 4000, horizonMs: 10_000 }),
  peers: S("copies lend to each other (bound)", {}, { peers: true }),
  ask: S("forward the call, refill beside it", { askFirst: 64 }),
  oracle: S("refunds stay in the region (not sound: a bound)", { oracle: true }),
  scarce: S("last units: only the leader sells", { scarceMs: 3000, putsTravel: true }),
  // together
  "ask+puts": S("forward, refunds travel along", { askFirst: 64, putsTravel: true }),
  "ask+puts+peak": S("... and long memory", { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3 }),
  all: S("... and last units", { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3, scarceMs: 3000 }),
  "all 1s": S("the same, last units below 1 s", { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3, scarceMs: 1000 }),
  "all 0.3s": S("the same, last units below 0.3 s", { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3, scarceMs: 300 }),
  "ask+puts+scarce": S("without the long memory", { askFirst: 64, putsTravel: true, scarceMs: 1000 }),
  full: S("all of it, last units below 0.3 s, the copy repeats a none", { ...FULL }),
  "full -ask": S("... but wait for borrows", { ...FULL, askFirst: 0 }),
  "full -puts": S("... but gossip refunds first", { ...FULL, putsTravel: false }),
  "full -memory": S("... but size shares as today", { ...FULL, memoryMs: 0, leads: 0 }),
  "full -scarce": S("... but no last-units mode", { ...FULL, scarceMs: 0 }),
  "full -none": S("... but ask the leader every time", { ...FULL, tellNone: false }),
  "full 0.1s": S("last units below 0.1 s", { ...FULL, scarceMs: 100 }),
  "full +peers": S("... and copies lend to each other (bound)", { ...FULL }, { peers: true }),
  "full +oracle": S("... and refunds stay in the region (not sound: a bound)", { ...FULL, oracle: true }),
  spare: S("a refill nobody waits for never makes the leader search", { spareOnly: true }),
  "full +spare": S("... and a refill nobody waits for never makes the leader search", { ...FULL, spareOnly: true }),
  "full +hedge": S("... and send slow borrows twice", { ...FULL, hedge: 1.5 }),
  "E* hedge": S("only send slow borrows twice", { hedge: 1.5 }),
  // the shipped defaults
  E: D("shipped defaults", {}),
  "E puts": D("refunds travel with the borrow", { putsTravel: true }),
  "E stay": D("leader placement weighs takes, not units", { weighTakes: true }),
  "E all": D("everything, with the shipped times", { askFirst: 64, putsTravel: true, memoryMs: 20_000, leads: 3, scarceMs: 3000, weighTakes: true }),
  "E full": D("all of it, with the shipped times", { ...FULL }),
  "E full -memory": D("... but size shares as today", { ...FULL, memoryMs: 0, leads: 0 }),
  "E full 5s": D("... and borrow for 5 s, refill at 2 s", { ...FULL, horizonMs: 5000, lowWaterMs: 2000 }),
  "E 5s": D("only: borrow for 5 s, refill at 2 s", { horizonMs: 5000, lowWaterMs: 2000 }),
  "E full 5s still": D("... and a leader that stays", { ...FULL, horizonMs: 5000, lowWaterMs: 2000 }, { config: { leaderMinOpsPerSec: 1e9 } }),
  // the recommended patch itself
  R: D("the recommended patch, its defaults", {}, { rec: true }),
  "R*": S("the recommended patch, copies from 2 operations/s and a leader that stays", {}, { rec: true }),
  "E full +stay": D("... and place the leader by takes", { ...FULL, weighTakes: true }),
};

export function make(name: string, seed: number): System {
  const v = VARIANTS[name];
  if (!v) throw new Error(`no variant ${name}`);
  if (v.base === "other") return SYSTEMS[name]!(seed) as System;
  const config: any = v.base === "E*" ? { ...TUNED, ...v.config, escrow: { ...star, ...v.escrow } } : { ...v.config, escrow: v.escrow };
  return new ElasticSystem(seed, { ...near, config });
}
