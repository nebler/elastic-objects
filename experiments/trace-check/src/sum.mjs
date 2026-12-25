/** Adds up the files that `run-parts.sh` leaves in tmp/: node src/sum.mjs NAME > results/NAME.json */
import { readFileSync, readdirSync } from "node:fs";
const dir = new URL("../tmp/", import.meta.url);
const t = { files: 0, runs: 0, events: 0, acked: 0, stopped: 0, harness: 0, steps: {}, notes: {}, findings: {} };
for (const f of readdirSync(dir).filter((f) => new RegExp(`^${process.argv[2]}\\d\\.\\d\\.json$`).test(f))) {
  const x = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
  t.files++;
  for (const k of ["runs", "events", "acked", "stopped", "harness"]) t[k] += x[k];
  for (const k of ["steps", "notes"]) for (const s in x[k]) t[k][s] = (t[k][s] ?? 0) + x[k][s];
  for (const [k, v] of Object.entries(x.findings)) {
    const y = (t.findings[k] ??= { runs: 0, times: 0, first: v.first });
    (y.runs += v.runs), (y.times += v.times);
    if (v.first.event < y.first.event) y.first = v.first;
  }
}
console.log(JSON.stringify(t, null, 1));
