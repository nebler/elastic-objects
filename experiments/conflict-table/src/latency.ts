/**
 * npm run latency : what a stricter label than needed costs, on the atlas's virtual clock.
 *
 * Simulated: the unmodified runtime with the atlas's three regions, latency
 * table and 1 ms of CPU per call. The leader stays in us-east. 60 calls/s of
 * the object's own merge keep a copy in every region, and the method in
 * question is called four times a second from each region for 12 s. 3 seeds.
 */
import { writeFileSync } from "node:fs";
import { seeded } from "@rt/core/clock.js";
import { ElasticSystem } from "../../atlas/src/elastic.js";
import { REGIONS, ZERO } from "../../atlas/src/world.js";
import { BucketPeek, Bucket, Reactions } from "../../atlas/objects/index.js";
import { TicketSale } from "../../../runtime/examples/ticket-sale.js";
import { Central } from "../../../products/allowance/test/baselines.js";
import { Central2, Reactions2, TicketSale2 } from "./variants.js";

type Mix = (k: number) => any;
const one = { userId: "u" };
const cases: [name: string, who: string, def: any, params: any, method: string, args: Mix, crowd: string, crowdArgs: any][] = [
  ["Reactions.close, exclusive", "operator once", Reactions, undefined, "close", () => undefined, "react", { emoji: "a" }],
  ["the same as a merge, another field", "", Reactions2, undefined, "close", () => undefined, "react", { emoji: "a" }],
  ["TicketSale.addTickets, exclusive", "operator", TicketSale, { tickets: 1e6 }, "addTickets", () => ({ n: 1 }), "buy", one],
  ["the same as a merge, another field", "", TicketSale2, { tickets: 1e6 }, "addTickets", () => ({ n: 1 }), "buy", one],
  ["Bucket.refill, sees acknowledged", "cron", Bucket, { burst: 1000 }, "refill", (window) => ({ window, add: 100, burst: 1000 }), "take", undefined],
  ["the same without `sees` (BucketPeek)", "", BucketPeek, { burst: 1000 }, "refill", (window) => ({ window, burst: 1000 }), "take", undefined],
  ["Central.reserve, exclusive (a baseline)", "user", Central, { amount: 1e6 }, "reserve", () => ({ amount: 1 }), "settle", { back: 1 }],
  ["the same as a merge, same field", "", Central2, { amount: 1e6 }, "reserve", () => ({ amount: 1 }), "settle", { back: 1 }],
];
const pct = (xs: number[], p: number) => xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;
const lines = ["what,called by,region,calls,p50 ms,p99 ms"];
for (const [name, who, def, params, method, args, crowd, crowdArgs] of cases) {
  const ms: Record<string, number[]> = Object.fromEntries(REGIONS.map((r) => [r, []]));
  for (let seed = 1; seed <= 3; seed++) {
    const sys = new ElasticSystem(def, seed, { spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9 }, params, () => null);
    const { clock } = sys;
    const rand = seeded(seed);
    void sys.start();
    await clock.runUntil(ZERO);
    let k = 0;
    let open = 0;
    for (let t = 0; t < 17_000; t += 50) {
      for (const r of REGIONS) {
        clock.after(t + rand() * 50, () => void sys.call(r, crowd, crowdArgs));
        if (t >= 5000 && t % 250 === 0) clock.after(t + rand() * 250, async () => {
          const [t0, n] = [clock.t, ++k];
          open++;
          const out = await sys.call(r, method, args(n));
          open--;
          if (!out.ok) throw new Error(`${name}: ${out.why}`);
          ms[r]!.push(clock.t - t0);
        });
      }
    }
    await clock.runUntil(ZERO + 22_000);
    if (open) throw new Error(`${name}: ${open} calls never ended`);
  }
  for (const r of REGIONS) lines.push(`"${name}",${who || "-"},${r},${ms[r]!.length},${pct(ms[r]!, 0.5).toFixed(1)},${pct(ms[r]!, 0.99).toFixed(1)}`);
}
console.log(lines.join("\n"));
writeFileSync("results/latency.csv", `${lines.join("\n")}\n`);
