/** tsx src/bill.ts <system> <rate> <demand>     who sends what, and who writes how much, in steady state */
import { build } from "../../allowance-bench/src/workload.js";
import { REGIONS, drive } from "./drive.js";
import { Elastic, SYSTEMS } from "./systems.js";

const [system = "X", rate = "100"] = process.argv.slice(2);
const sys = SYSTEMS[system]!(1) as Elastic;
const w = build({ seed: 1, seconds: 60, rate: Number(rate), fill: 4, weights: Object.fromEntries(REGIONS.map((r) => [r, 1])) });
const sent: Record<string, number> = {};
const rows: Record<string, number> = {};
let base: Record<string, number> = {};
const read = () => {
  const out: Record<string, number> = {};
  for (const c of sys.clouds.values()) for (const n of c.nodes.values() as Iterable<any>) out[n.name] = n.journal.stats.rows;
  return out;
};
await drive(sys, w, {
  watch: {
    everyMs: 100,
    f: (t) => {
      if (t < 30_000 || Object.keys(base).length) return;
      base = read();
      for (const c of sys.clouds.values() as Iterable<any>) {
        const call = c.net.call;
        c.net.call = (from: string, to: string, m: string, a: any) => ((sent[`${m} → ${to.split("/")[2] ?? "dir"}`] = (sent[`${m} → ${to.split("/")[2] ?? "dir"}`] ?? 0) + 1), call(from, to, m, a));
      }
    },
  },
});
const n = w.requests.filter((r) => r.t > 30_000).length;
for (const [k, v] of Object.entries(read())) rows[k.split("/").slice(1).join("/")] = (v - (base[k] ?? 0)) / n;
const per = (o: Record<string, number>, d = 1) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Number((v / d).toFixed(3))]));
console.log(system, rate, "per request after 30 s: messages", per(sent, n), "rows", per(rows));
