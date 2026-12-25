/**
 * npm run bench [-- workload,...]: the controls and the elastic object, in one process, one run at a time.
 * SYSTEMS=controls|elastic|name,... RATES=10,300,3000 SEEDS=3 DRY=1 DEMAND=even|stays
 * Rows are merged into results/<demand>/<workload>.jsonl by workload, load, system and seed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { LOADS } from "../../atlas/src/drive.js";
import { WORKLOADS } from "../../atlas/src/workloads.js";
import { CONTROLS, type ControlRow, ELASTIC, hasParts, line, run, words } from "./systems.js";

const names = process.argv[2]?.split(",");
const rates = process.env.RATES?.split(",").map(Number);
const seeds = Number(process.env.SEEDS ?? 3);
const want = process.env.SYSTEMS ?? "all";
const groups: Record<string, string[]> = { all: [...Object.keys(ELASTIC), ...Object.keys(CONTROLS)], elastic: Object.keys(ELASTIC), controls: Object.keys(CONTROLS) };
const systems = groups[want] ?? want.split(",");
const dir = `results/${process.env.DEMAND ?? "moves"}`;
const key = (r: ControlRow) => `${String(r.rate).padStart(5)} ${r.system} ${r.seed}`;

for (const w of WORKLOADS) {
  if (names && !names.some((n) => w.name.startsWith(n))) continue;
  const file = `${dir}/${w.name.replaceAll(" ", "-")}.jsonl`;
  for (const l of LOADS) {
    if (rates && !rates.includes(l.rate)) continue;
    for (const system of systems) {
      if (system.startsWith("fast") && l.rate < 3000) continue; // capacity does not matter there
      // The elastic object looks at every key for these two reads, which takes longer than that.
      if ((system === "fast elastic" || system === "fast shipped") && w.readCpuMs) continue;
      if (system === "parts" && !hasParts(w, l)) continue;
      if (!w.read && /replicas|both/.test(system)) continue; // nothing to read: a copy would never be asked
      if (system === "shipped" && l.rate >= 300 && Object.keys(w.tuned).join() === "spawnOpsPerSec") continue; // as in the atlas
      // Minutes for each run, and nothing to learn: every read looks at every key.
      if (system === "tuned" && l.rate === 3000 && w.readCpuMs) continue;
      const elastic = system in ELASTIC;
      // The atlas has these runs, and a repeat gives the same numbers to the last digit. One seed adds the mean and p90.
      const repeats = system === "tuned" || system === "shipped" ? 1 : seeds;
      for (let seed = 1; seed <= repeats; seed++) {
        const sys = elastic ? ELASTIC[system]!(w, l, seed) : CONTROLS[system]!(w, l, seed);
        const row = await run(w, l, system, seed, sys, elastic);
        console.log(words(row));
        if (process.env.DRY) continue;
        mkdirSync(dir, { recursive: true });
        const old = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((x) => JSON.parse(x) as ControlRow) : [];
        const all = [...old.filter((r) => key(r) !== key(row)), row].sort((a, b) => (key(a) < key(b) ? -1 : 1));
        writeFileSync(file, `${all.map(line).join("\n")}\n`);
      }
    }
  }
}
