/** npm run bench [-- workload,...] : every workload at every load on every system. One process, one run at a time. */
import { mkdirSync, writeFileSync } from "node:fs";
import { LOADS, type Result, drive } from "./drive.js";
import { ElasticSystem } from "./elastic.js";
import { Central } from "./rivals.js";
import { type Load, WORKLOADS, type Workload } from "./workloads.js";
import type { System } from "./world.js";

const cpu = (w: Workload, l: Load) => (w.readCpuMs ? { cpuMs: { read: w.readCpuMs(l) } as any } : {});
/** "tuned" and "shipped" are the elastic object. "fast" is the central object with room for 20,000 calls a second, like one Redis. */
export const SYSTEMS: Record<string, (w: Workload, l: Load, seed: number) => System> = {
  tuned: (w, l, s) => new ElasticSystem(w.def, s, { ...w.tuned, ...cpu(w, l) }, w.params(l), w.shape),
  shipped: (w, l, s) => new ElasticSystem(w.def, s, cpu(w, l), w.params(l), w.shape),
  central: (w, l, s) => new Central(s, w.logic(l)),
  fast: (w, l, s) => new Central(s, w.logic(l), 0.05),
  rival: (w, l, s) => w.make(s, l),
};
export interface Row {
  workload: string;
  rate: number;
  system: string;
  seed: number;
  result?: Result;
  failed?: string;
}

if (process.argv[1]?.endsWith("run.ts")) {
  const names = process.argv[2]?.split(",");
  const seeds = Number(process.env.SEEDS ?? 3);
  const rates = process.env.RATES?.split(",").map(Number);
  const systems = process.env.SYSTEMS?.split(",") ?? Object.keys(SYSTEMS);
  const dir = process.env.DEMAND ? `results/${process.env.DEMAND}` : "results";
  mkdirSync(dir, { recursive: true });
  for (const w of WORKLOADS) {
    if (names && !names.some((n) => w.name.startsWith(n))) continue;
    const rows: Row[] = [];
    for (const l of LOADS) {
      if (rates && !rates.includes(l.rate)) continue;
      for (const system of systems) {
        // From 300/s on every region is above both spawn thresholds, so these two rows would be equal.
        if (system === "shipped" && l.rate >= 300 && Object.keys(w.tuned).join() === "spawnOpsPerSec") continue;
        // One such run takes minutes of real time: each read looks at 15,000 keys.
        const repeats = w.name === "presence" && l.rate === 3000 && system === "tuned" ? 1 : seeds;
        for (let seed = 1; seed <= repeats; seed++) {
          const row: Row = { workload: w.name, rate: l.rate, system, seed };
          const sys = SYSTEMS[system]!(w, l, seed);
          try {
            row.result = await drive(sys, w, l, seed, sys instanceof ElasticSystem);
          } catch (e) {
            row.failed = String((e as Error).stack ?? e).slice(0, 600);
          }
          rows.push(row);
          const r = row.result;
          const ms = (x: number) => (x >= 20 ? x.toFixed(0) : x.toFixed(1));
          console.log(
            `${w.name} ${l.rate}/s ${system} #${seed}: ` +
              (r
                ? `ok ${(100 * r.answered).toFixed(1)}% (cold ${(100 * r.answeredCold).toFixed(0)}%) ${w.main} ${ms(r.main.p50)}/${ms(r.main.p99)} [${r.phases.map(ms).join(" ")}]${r.read ? ` ${w.read} ${ms(r.read.p50)}/${ms(r.read.p99)}` : ""} $${r.dollarsPerMillion.toFixed(2)} msg ${r.messages.toFixed(2)} rows ${r.rows.toFixed(2)}${r.verdict.served !== undefined ? ` served ${(100 * r.verdict.served).toFixed(1)}%` : ""}${r.verdict.stale !== undefined ? ` stale ${(100 * r.verdict.stale).toFixed(1)}%` : ""} ${r.verdict.broken.length ? `BROKEN: ${r.verdict.broken.join("; ")}` : "rule holds"}${r.verdict.note ? ` (${r.verdict.note})` : ""} ${r.end ?? ""} ${(r.realMs / 1000).toFixed(1)}s ${Object.keys(r.errors).length ? JSON.stringify(r.errors) : ""}`
                : `FAILED ${row.failed}`),
          );
        }
      }
    }
    if (!process.env.DRY) writeFileSync(`${dir}/${w.name.replaceAll(" ", "-")}.json`, `${JSON.stringify(rows, null, 1)}\n`);
  }
}
