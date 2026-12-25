/** Paths of the model as tests of the real core, and a few recorded runs checked against the model. */
import { expect, it } from "vitest";
import { checkedRun } from "../src/runs.js";
import { WORLDS, paths, sample } from "../src/paths.js";
import { replay } from "../src/replay.js";

const N = Number(process.env.SAMPLE ?? 150);
/** Known: `Superseded` says `ran: "no"` (plan/blood-failover.md, counterexample 1). */
const known = /^a caller is told that its call did not run/;

for (const [name, m] of Object.entries(WORLDS))
  it(`paths of ${name}`, async () => {
    for (const p of sample(paths(m).paths, N)) {
      const r = await replay(m, p);
      if (r.result === "WRONG" && !known.test(r.why)) expect.fail(`${r.why}\n${JSON.stringify(p)}`);
    }
  });

if (process.env.RUNS !== "0") it("recorded runs", async () => {
  for (let seed = 1; seed <= 3; seed++) {
    const { c } = await checkedRun({ seed, ms: 10_000 });
    expect(c.findings.filter((f) => f.kind !== "reused ballot")).toEqual([]);
  }
});
