/**
 * `tsx src/bench.ts <suite...>` writes results/<suite>.jsonl, one line per run.
 * `tsx src/report.ts` prints the tables. `SEEDS=1` for a quick look. `ONLY="6 regions O 1"` adds one missing line (case, system, seed).
 */
import { appendFileSync, writeFileSync } from "node:fs";
import type { Load } from "./buyers.js";
import { type Scenario, type SystemName, scenario } from "./scenario.js";

const SEEDS = Number(process.env.SEEDS ?? 3);
const FIVE = { regions: ["us-east", "eu", "us-west", "asia", "sa"], weights: [0.35, 0.3, 0.15, 0.15, 0.05] };
const THREE = { regions: ["us-east", "eu", "asia"], weights: [0.45, 0.35, 0.2] };
const SIX = { regions: ["us-east", "eu", "us-west", "asia", "sa", "au"], weights: [0.33, 0.28, 0.14, 0.14, 0.05, 0.06] };

type Case = Scenario & { case: string };
const cross = (systems: SystemName[], cases: [string, Omit<Scenario, "system" | "load"> & { load?: Partial<Load> }][]): Case[] =>
  cases.flatMap(([name, c]) => systems.map((system) => ({ ...c, case: name, system })));

const SUITES: Record<string, () => Case[]> = {
  /** Everybody wants the same front sections, five regions, more and more buyers a second. */
  rate: () => cross(["A", "B", "S", "S-equal", "O", "O5"], [["100/s", { load: { perSec: 100, buyers: 4000 } }], ["300/s", { load: { perSec: 300 } }], ["1000/s", { load: { perSec: 1000 } }]]),
  /** A flash sale. */
  flash: () => cross(["A", "B", "S", "O", "O4"], [["3000/s", { load: { perSec: 3000 } }]]),
  regions: () => cross(["A", "B", "S", "O"], [["3 regions", { load: { ...THREE, perSec: 300 } }], ["6 regions", { load: { ...SIX, perSec: 300 } }]]),
  /** Each region has favourite sections of its own. */
  taste: () => cross(["A", "B-placed", "S", "O"], [["own favourites", { load: { perSec: 300, affinity: 1 } }]]),
  /** The regions come one after the other: 80% of the buyers of the moment are in one of them. */
  wave: () => cross(["A", "B", "S", "S-equal", "O", "O5"], [["wave", { load: { perSec: 300, shape: "wave" } }]]),
  /** Only the best in a section, or only places on the map. */
  kind: () => cross(["A", "S", "O"], [["best only", { load: { perSec: 300, named: 0, anywhere: 0.1 } }], ["map only", { load: { perSec: 300, named: 1, anywhere: 0 } }]]),
  /** Fours, with blocks of a whole row and of half a row and a quarter. */
  groups: () => cross(["O"], [20, 10, 5].map((perBlock) => [`fours, blocks of ${perBlock}`, { venue: { perBlock }, load: { perSec: 300, groups: [0, 0, 0, 1], buyers: 7500 } }])),
  /** Where do the wrong answers "none left" come from? As shipped, a copy repeats "none" for 100 ms. */
  none: () => cross(["O"], [["repeats 'none' for 100 ms", { load: { perSec: 300 } }], ["asks every time", { load: { perSec: 300 }, owned: { noneMs: 0.001 } }]]),
  /** A region is cut off from second 5 to second 15. */
  cut: () => cross(["A", "B", "S", "O"], [["eu cut off", { load: { perSec: 300 }, cut: { region: "eu", from: 5000, to: 15_000 } }], ["us-east cut off", { load: { perSec: 300 }, cut: { region: "us-east", from: 5000, to: 15_000 } }]]),
};

for (const suite of process.argv.slice(2)) {
  const file = new URL(`../results/${suite}.jsonl`, import.meta.url);
  const only = process.env.ONLY;
  if (!only) writeFileSync(file, "");
  for (let seed = 1; seed <= SEEDS; seed++) {
    for (const { case: name, ...c } of SUITES[suite]!()) {
      if (only && only !== `${name} ${c.system} ${seed}`) continue;
      const t = Date.now();
      const row = await scenario({ ...c, load: { ...FIVE, ...c.load, seed } });
      appendFileSync(file, `${JSON.stringify({ case: name, ...row })}\n`);
      console.log(suite, seed, name, c.system, `${Date.now() - t} ms`);
    }
  }
}
