/** npx tsx src/tune.ts <workload,...>: which settings suit the objects with a quantity? 300/s, one seed. */
import { LOADS, drive } from "./drive.js";
import { ElasticSystem } from "./elastic.js";
import { WORKLOADS } from "./workloads.js";

const l = LOADS[1]!;
const stays = { leaderMinOpsPerSec: 1e9 };
const SETS: Record<string, any> = {
  shipped: {},
  "5 s share": { ...stays, escrow: { horizonMs: 5000, lowWaterMs: 2000 } },
  "2 s share": { ...stays, escrow: { horizonMs: 2000, lowWaterMs: 700 } },
  "1 s, leader stays": stays,
  "0.5 s share": { ...stays, escrow: { horizonMs: 500, lowWaterMs: 250 } },
  "1 s, 'none' for 500 ms": { ...stays, escrow: { exhaustedBackoffMs: 500 } },
  "5 s, 'none' for 500 ms": { ...stays, escrow: { horizonMs: 5000, lowWaterMs: 2000, exhaustedBackoffMs: 500 } },
  "5 s, 'none' for 1 s": { ...stays, escrow: { horizonMs: 5000, lowWaterMs: 2000, exhaustedBackoffMs: 1000 } },
  "5 s, leader moves": { escrow: { horizonMs: 5000, lowWaterMs: 2000 } },
};
for (const w of WORKLOADS.filter((w) => process.argv[2]!.split(",").some((n) => w.name.startsWith(n))))
  for (const [name, c] of Object.entries(SETS)) {
    const r = await drive(new ElasticSystem(w.def, 1, { spawnOpsPerSec: 2, ...c }, w.params(l), w.shape), w, l, 1, true);
    console.log(`${w.name} | ${name} | ${r.main.p50.toFixed(1)} / ${r.main.p99.toFixed(0)} ms | served ${(100 * r.verdict.served!).toFixed(1)}% | $${r.dollarsPerMillion.toFixed(2)} | ${r.verdict.broken.join("; ") || "rule holds"}`);
  }
