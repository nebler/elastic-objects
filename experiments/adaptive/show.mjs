/** node show.mjs <result> [systems]     the parts of the bill, medians over seeds */
import { readFileSync } from "node:fs";
const [name, only] = process.argv.slice(2);
const { rows } = JSON.parse(readFileSync(new URL(`results/${name}.json`, import.meta.url)));
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
for (const g of Map.groupBy(rows.filter((r) => !only || only.split(",").includes(r.system)), (r) => JSON.stringify(r.point) + r.system).values()) {
  const f = (k) => mid(g.map((r) => r.m[k]));
  console.log(JSON.stringify(g[0].point).padEnd(34), g[0].system.padEnd(7), `msg ${f("messages").toFixed(2)} rows ${f("rows").toFixed(2)} up ${f("activeMs").toFixed(0)} ms $ ${f("cost").toFixed(2)} p50 ${f("p50").toFixed(0)} p99 ${f("p99").toFixed(0)} all ${f("p99All").toFixed(0)}`, `copies ${mid(g.map((r) => r.copies ?? 0)).toFixed(1)} moves ${mid(g.map((r) => r.moves ?? 0))}`);
}
