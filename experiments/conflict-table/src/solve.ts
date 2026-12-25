/** npm run solve : asks the solver about the encoded objects, compares with the table by testing, writes results/solver.csv. */
import { writeFileSync } from "node:fs";
import { derive } from "./derive.js";
import { api } from "./smt/fields.js";
import { ENCODED } from "./smt/objects.js";
import { apart, keepsRule } from "./smt/ask.js";
import { SUBJECTS } from "./subjects.js";

/** See the note in smt/fields.ts. */
async function twice(...q: Parameters<typeof apart>) {
  const [a, b] = [await apart(...q), await apart(...q)];
  if (a.kinds.join() !== b.kinds.join() || a.verdict !== b.verdict) throw new Error(`the solver changed its mind: ${q[1]} | ${q[2]}`);
  return a;
}

const out: string[][] = [["object", "one copy", "the other", "solver", "kinds", "testing", "kinds", "agree", "solver's example"]];
const count = { pairs: 0, proved: 0, conflict: 0, unknown: 0, agree: 0 };
for (const o of ENCODED) {
  const t = derive({ ...SUBJECTS.find((s) => s.id === o.name)!, branches: 0 }); // pairs only
  const ms = Object.keys(o.methods);
  console.log(`\n${o.name}: rule and shape, one method at a time: ${(await Promise.all(ms.map(async (m) => `${m} ${await keepsRule(o, m)}`))).join(", ")}`);
  for (const [i, x] of ms.entries())
    for (const y of ms.slice(i)) {
      const both = [await twice(o, [x], [y])];
      if (x !== y && o.pools.length) both.push(await twice(o, [y], [x])); // who is first at the pool matters
      const kinds = [...new Set(both.flatMap((r) => r.kinds))];
      const verdict = kinds.length ? "conflict" : both.some((r) => r.verdict === "unknown") ? "unknown" : "proved";
      const p = t.pairs.find((q) => (q.x === x && q.y === y) || (q.x === y && q.y === x))!;
      const tested = p.conflict.length ? "conflict" : "none found";
      const agree = (verdict === "conflict") === (tested === "conflict");
      count.pairs++;
      count[verdict]++;
      if (agree) count.agree++;
      out.push([o.name, x, y, verdict, kinds.join(" "), tested, [...p.conflict].sort().join(" "), agree ? "yes" : "NO", both.find((r) => r.example)?.example ?? ""]);
      console.log(`${agree ? " " : "!"} ${x} + ${y}: ${verdict} ${kinds} / testing: ${tested} ${p.conflict} ${agree ? "" : both.find((r) => r.example)?.example ?? ""}`);
    }
}
// One copy ahead by a call: for the objects that are small enough, among methods that no pair makes exclusive.
for (const o of ENCODED.filter((e) => e.name !== "SwarmBoard")) {
  const mergeable = Object.keys(o.methods).filter((m) => !out.some((l) => l[0] === o.name && l[3] === "conflict" && (l[1] === m || l[2] === m)));
  for (const w of mergeable) for (const x of mergeable) for (const y of mergeable) {
    const r = await twice(o, [w, x], [y]);
    out.push([o.name, `${w}, ${x}`, y, r.verdict, r.kinds.join(" "), "", "", "", r.example ?? ""]);
    if (r.verdict !== "proved") console.log(`  ${o.name}: ${w}, ${x} | ${y}: ${r.verdict} ${r.kinds} ${r.example ?? ""}`);
  }
}
console.log(count);
writeFileSync("results/solver.csv", out.map((l) => l.map((c) => (/[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(",")).join("\n") + "\n");
api.em.PThread.terminateAllThreads();
process.exit(0);
