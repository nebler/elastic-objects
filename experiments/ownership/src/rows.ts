/**
 * The same mechanism for rows of a table: a block is one row, and a call is any
 * exclusive method that reads and writes that row. Which rule should move rows?
 *
 *   central    every row is the leader's
 *   hashed     a fixed owner per row, chosen by its number: ordinary sharding
 *   first      the first caller's region owns it for ever, others are forwarded
 *   third      as "first", and it moves after three calls in a row from another region (SLOG's trigger)
 *   always     it moves to every caller
 */
import { writeFileSync } from "node:fs";
import { seeded } from "../../../runtime/src/core/clock.js";
import { pct } from "./scenario.js";
import { slots } from "./slots.js";
import { Owned } from "./systems.js";
import { World } from "./world.js";

const REGIONS = ["us-east", "eu", "us-west", "asia", "sa"];
const V = { seats: 100, perSection: 100, perRow: 1, perBlock: 1 };
const CALLS = 40;
type Policy = "central" | "hashed" | "first" | "third" | "always";
type Next = (row: number, call: number, x: () => number) => number;
/** Who calls a row next. */
const PATTERNS: Record<string, Next> = {
  "one region only": (row) => row % 5,
  "10% from elsewhere": (row, _c, x) => (x() < 0.1 ? Math.floor(x() * 5) : row % 5),
  "30% from elsewhere": (row, _c, x) => (x() < 0.3 ? Math.floor(x() * 5) : row % 5),
  "home moves every 20 calls": (row, c) => (row + Math.floor(c / 20)) % 5,
  "home moves every 5 calls": (row, c) => (row + Math.floor(c / 5)) % 5,
  "two regions in turn": (row, c) => (row + (c % 2)) % 5,
  "any region (names, no locality)": (_r, _c, x) => Math.floor(x() * 5),
};

async function one(policy: Policy, pattern: string, seed: number) {
  let conflicts = 0;
  const done = new Map<number, number>();
  const w = new World(slots({ venue: V, cls: "owner", onConflict: () => conflicts++, onEvent: (row) => done.set(row, (done.get(row) ?? 0) + 1) }), { regions: REGIONS, seed });
  const s = new Owned(w, V, { holdMs: 1000 });
  await w.sim.run(() => s.start());
  const at = (r: number) => s.copyFor(REGIONS[r]!, 0);
  if (policy === "hashed") await w.sim.run(() => Promise.all(Array.from({ length: V.seats }, (_, row) => s.pull("us-east", row, at((row * 7919) % 5)))));
  await w.sim.advance(2000);
  const before = w.sim.messages;
  const ms: number[] = [];
  let moves = 0;
  const row = async (i: number) => {
    const x = seeded(seed * 1e5 + i);
    let owner = -1;
    let streak: [region: number, n: number] = [-1, 0];
    await w.clock.sleep(x() * 500);
    for (let c = 0; c < CALLS; c++) {
      const r = PATTERNS[pattern]!(i, c, x);
      const t0 = w.clock.t;
      streak = streak[0] === r ? [r, streak[1] + 1] : [r, 1];
      const move = policy === "always" ? owner !== r : policy === "first" || policy === "third" ? owner < 0 || (policy === "third" && owner !== r && streak[1] >= 3) : false;
      if (move) {
        if (!(await s.pull(REGIONS[r]!, i, at(r)))) throw new Error("a move failed without a fault");
        owner = r;
        moves++;
      }
      const a = await s.decide(REGIONS[r]!, "touch", `r${i}.${c}`, [i]);
      if (a.kind !== "ok") throw new Error(JSON.stringify(a));
      ms.push(w.clock.t - t0);
      await w.clock.sleep(x() * 1000);
    }
  };
  await w.sim.run(() => Promise.all(Array.from({ length: V.seats }, (_, i) => row(i))));
  const messages = w.sim.messages - before;
  if (conflicts || [...done.values()].some((n) => n !== CALLS)) throw new Error("a call was lost or ran twice");
  return { pattern, policy, seed, mean: ms.reduce((a, b) => a + b, 0) / ms.length, p50: pct(ms, 0.5), p99: pct(ms, 0.99), movesPer100: (100 * moves) / ms.length, messagesPerCall: messages / ms.length };
}

const POLICIES: Policy[] = ["central", "hashed", "first", "third", "always"];
const out = [];
for (const pattern of Object.keys(PATTERNS)) {
  for (const policy of POLICIES) {
    const r = await one(policy, pattern, 1);
    out.push(r);
    console.log(pattern.padEnd(34), policy.padEnd(8), `mean ${r.mean.toFixed(0)} p50 ${r.p50.toFixed(0)} p99 ${r.p99.toFixed(0)} moves/100 ${r.movesPer100.toFixed(1)} msgs/call ${r.messagesPerCall.toFixed(1)}`);
  }
}
writeFileSync(new URL("../results/rows.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
