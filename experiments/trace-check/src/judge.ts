/** What `mutants.mjs` runs on each changed core. Prints one JSON line: the first complaint of each judge, or "". */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type Path, WORLDS, paths, sample } from "./paths.js";
import { replay } from "./replay.js";
import { checkedRun } from "./runs.js";

process.on("unhandledRejection", () => {});
const known = /^a caller is told that its call did not run/;
if (process.argv[2] === "model") {
  // 100 paths of each world, the same for every mutant.
  const cache = new URL("./chosen-paths.json", import.meta.url);
  if (!existsSync(cache)) writeFileSync(cache, JSON.stringify(Object.fromEntries(Object.entries(WORLDS).map(([k, m]) => [k, sample(paths(m).paths, 100)]))));
  const chosen: Record<string, Path[]> = JSON.parse(readFileSync(cache, "utf8"));
  let model = "";
  let run = 0;
  for (const [name, m] of Object.entries(WORLDS)) {
    if (model) break;
    for (const p of chosen[name]) {
      run++;
      const r = await replay(m, p);
      if (r.result !== "WRONG" || known.test(r.why)) continue;
      model = `${name}, path ${run}: ${r.why.split("\n")[0].slice(0, 220)}`;
      break;
    }
  }
  console.log(JSON.stringify({ model }));
} else if (process.argv[2] === "long") {
  // The harness alone, for longer: 6 runs of 40 s.
  let harness = "";
  for (let seed = 1; seed <= 6 && !harness; seed++) {
    const { problems } = await checkedRun({ seed });
    if (problems.length) harness = `seed ${seed}: ${problems[0].slice(0, 200)}`;
  }
  console.log(JSON.stringify({ harness }));
} else {
  let [harness, checker] = ["", ""];
  for (let seed = 1; seed <= 3; seed++) {
    const { c, problems } = await checkedRun({ seed, ms: 20_000 });
    const f = c.findings.find((x) => x.kind !== "reused ballot");
    if (problems.length) harness ||= `seed ${seed}: ${problems[0].slice(0, 200)}`;
    if (f) checker ||= `seed ${seed}: ${f.kind}: ${f.detail.slice(0, 200)}`;
    if (harness && checker) break;
  }
  console.log(JSON.stringify({ harness, checker }));
}
process.exit(0);
