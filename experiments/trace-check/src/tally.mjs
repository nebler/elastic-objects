/** Who noticed which change: node src/tally.mjs [tmp/mutants.*.json]. Given parts, it first joins them into results/mutants.json. */
import { readFileSync, writeFileSync } from "node:fs";
const out = new URL("../results/mutants.json", import.meta.url);
const parts = process.argv.slice(2);
if (parts.length) writeFileSync(out, `${JSON.stringify(Object.assign({}, ...parts.map((f) => JSON.parse(readFileSync(f, "utf8")))), null, 1)}\n`);
const groups = {};
for (const [id, m] of Object.entries(JSON.parse(readFileSync(out, "utf8")))) {
  const who = ["model", "harness", "checker"].filter((j) => m[j]).join(" + ") || "nobody";
  ((groups[m.group] ??= {})[who] ??= []).push(id);
}
for (const g in groups) for (const who in groups[g]) console.log(`${g}, ${who}: ${groups[g][who].length}${who === "nobody" ? "" : ` (${groups[g][who].join(", ")})`}`);
