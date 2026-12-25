/** Compares the branches that two coverage reports reach: node src/coverage.mjs A.json B.json [--missing] */
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2, 4).map((f) => JSON.parse(readFileSync(f, "utf8")));
const missing = process.argv.includes("--missing");
for (const f of Object.keys(a)) {
  if (!b[f]) continue;
  const [x, y] = [a[f], b[f]];
  let [n, A, B, both] = [0, 0, 0, 0];
  const onlyA = [], onlyB = [], none = [];
  for (const id in x.b) x.b[id].forEach((hits, i) => {
    n++;
    const other = y.b[id]?.[i] ?? 0;
    const at = `${x.branchMap[id].locations[i]?.start?.line ?? x.branchMap[id].loc.start.line}:${x.branchMap[id].type}${i}`;
    if (hits) A++;
    if (other) B++;
    if (hits && other) both++;
    if (hits && !other) onlyA.push(at);
    if (!hits && other) onlyB.push(at);
    if (!hits && !other) none.push(at);
  });
  console.log(`${f.split("/").at(-1)}: ${n} branches; first ${A}, second ${B}, together ${A + B - both}`);
  if (missing) console.log(`  only first: ${onlyA.join(" ")}\n  only second: ${onlyB.join(" ")}\n  neither: ${none.join(" ")}`);
}
