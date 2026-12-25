import { chaos } from "../tests/chaos.js";
/** Many seeds: `tsx src/chaos-run.ts '{"n":100,"loss":0.05}'`. Prints failing seeds. */
const o = JSON.parse(process.argv[2] ?? "{}");
const from = o.from ?? 1;
const sum = { runs: 0, bad: [] as number[], crashes: 0, dups: 0, moves: 0, expired: 0, midChecks: 0, calls: 0, unanswered: 0 };
for (let s = from; s < from + (o.n ?? 1); s++) {
  const t = Date.now();
  const r = await chaos({ ...o, seed: s }).catch((e) => ({ problems: ["threw " + e], crashes: 0, dups: 0, moves: 0, midChecks: 0, told: [], final: { expired: 0 } }) as any);
  sum.runs++;
  if (o.v) console.log(s, Date.now() - t);
  sum.crashes += r.crashes; sum.dups += r.dups; sum.moves += r.moves; sum.expired += r.final.expired; sum.midChecks += r.midChecks; sum.calls += r.told.length;
  sum.unanswered += r.told.filter((x: any) => x.kind === "failed").length;
  if (r.problems.length) {
    sum.bad.push(s);
    if (sum.bad.length <= (o.show ?? 3)) console.log(`seed ${s}:`, r.problems.slice(0, 5));
  }
}
console.log(JSON.stringify(o), JSON.stringify(sum));
