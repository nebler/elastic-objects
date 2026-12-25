/** Short form of the results of replay.ts: node src/print.mjs FILE... (parts are added up) */
import { readFileSync } from "node:fs";
const all = {};
for (const f of process.argv.slice(2)) for (const [k, x] of Object.entries(JSON.parse(readFileSync(f, "utf8")))) {
  const s = (all[k] ??= { states: x.states, edges: x.edges, tests: x.tests, run: 0, same: 0, declined: {}, wrong: {} });
  s.run += x.run;
  s.same += x.same;
  for (const d in x.declined) s.declined[d] = (s.declined[d] ?? 0) + x.declined[d];
  for (const w in x.wrong) {
    const y = (s.wrong[w] ??= { times: 0, shortest: x.wrong[w].shortest, why: x.wrong[w].why });
    y.times += x.wrong[w].times;
    if (x.wrong[w].shortest.acts.length < y.shortest.acts.length) Object.assign(y, { shortest: x.wrong[w].shortest, why: x.wrong[w].why });
  }
}
for (const [k, s] of Object.entries(all)) {
  console.log(`${k}: ${s.states} states, ${s.edges} edges, ${s.tests} paths; run ${s.run}, same ${s.same}`);
  for (const d in s.declined) console.log(`  the code cannot do it ${s.declined[d]}: ${d}`);
  for (const w of Object.values(s.wrong)) console.log(`  DIFFERENT ${w.times}: ${w.why}\n    shortest: ${w.shortest.acts.map((a) => `${a[0]}(${a.slice(1).join(" ")})`).join(", ")} [${w.shortest.last}]`);
}
