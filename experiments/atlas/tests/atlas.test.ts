/** Is the harness fair, and do the judges notice a system that lies? */
import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "../src/classify.js";
import { drive } from "../src/drive.js";
import { ElasticSystem } from "../src/elastic.js";
import { Central, type Logic } from "../src/rivals.js";
import { compare, type Cell } from "../src/table.js";
import { type Load, WORKLOADS } from "../src/workloads.js";

const small: Load = { rate: 60, ms: 30_000 };
const by = (name: string) => WORKLOADS.find((w) => w.name === name)!;

test("the checker passes every object, and finds the ones that are wrong on purpose", async () => {
  for (const { def, good, r } of await classify(1)) assert.equal(r.ok, good, `${def.name}\n${r.report}`);
});

for (const w of WORKLOADS)
  test(`${w.name}: the rule holds on the central object, the standard design and the elastic object`, async () => {
    for (const [name, sys, elastic] of [
      ["central", new Central(1, w.logic(small)), false],
      ["standard", w.make(1, small), false],
      ["elastic", new ElasticSystem(w.def, 1, w.tuned, w.params(small), w.shape), true],
    ] as const) {
      const r = await drive(sys, w, small, 1, elastic);
      assert.deepEqual(r.verdict.broken, [], name);
      assert.equal(r.answered, 1, `${name}: ${JSON.stringify(r.errors)}`);
    }
  });

/** The plain logic with a fault: `lie` may change an answer, or skip the call. */
const broken = (name: string, lie: (l: Logic, m: string, a: any, now: number, n: number) => { value: any; write: boolean }) => {
  const w = by(name);
  const logic = w.logic(small);
  let n = 0;
  return drive(new Central(1, { apply: (m, a, now) => lie(logic, m, a, now, n++), final: () => logic.final() }), w, small, 1, false);
};
const LIES: [string, string, Parameters<typeof broken>[1]][] = [
  ["reactions", "loses one vote in a hundred", (l, m, a, now, n) => (m === "react" && n % 100 === 0 ? { value: { counted: true }, write: true } : l.apply(m, a, now))],
  ["auction", "accepts a low bid", (l, m, a, now) => {
    const r = l.apply(m, a, now);
    return r.value.why === "low" ? { value: { accepted: true, why: null, amount: a.amount }, write: true } : r;
  }],
  ["leaderboard", "forgets a score", (l, m, a, now, n) => (m === "submit" && a.player === "p7" ? { value: undefined, write: true } : l.apply(m, a, now))],
  ["rate limit", "lets everybody in", () => ({ value: { allowed: true }, write: false })],
  ["ad pacing", "says yes when it should not", (l, m, a, now) => (m === "spend" ? { value: { ok: true }, write: true } : l.apply(m, a, now))],
  ["game economy", "mints the same item twice", (l, m, a, now, n) => (m === "mint" && n % 100 === 0 ? { value: { item: "0" }, write: true } : l.apply(m, a, now))],
  ["presence", "counts a tenth too few, and more", (l, m, a, now) => (m === "online" ? { value: { n: l.apply(m, a, now).value.n * 0.8 }, write: false } : l.apply(m, a, now))],
  ["promo code", "gives a user a second code", (l, m, a, now) => {
    const r = l.apply(m, a, now);
    return r.value.why === "already" ? { value: { got: true, why: null }, write: true } : r;
  }],
  ["credits wallet", "sells on credit", (l, m, a, now) => (m === "debit" ? { value: { ok: true }, write: true } : l.apply(m, a, now))],
];
for (const [name, what, lie] of LIES)
  test(`the judge of ${name} notices a system that ${what}`, async () => {
    assert.notDeepEqual((await broken(name, lie)).verdict.broken, []);
  });

test("the verdict: better in one thing and worse in none is a win; a trade is a tie", () => {
  const c = (p50: number, p99: number, dollars: number, ok = true): Cell => ({ ok, why: ok ? "" : "broken", answered: 1, cold: 1, methods: { m: { p50, p99 } }, phases: [], dollars, notes: "", end: "" });
  assert.equal(compare(c(5, 10, 1), c(100, 200, 1)).out, "win");
  assert.equal(compare(c(5, 900, 1), c(100, 200, 1)).out, "tie");
  assert.equal(compare(c(5, 10, 4), c(6, 12, 1)).out, "lose");
  assert.equal(compare(c(5, 10, 1.5), c(6, 12, 1)).out, "tie");
  assert.equal(compare(c(5, 10, 1, false), c(100, 200, 1)).out, "lose");
  assert.equal(compare(c(500, 1000, 9), c(5, 10, 1, false)).out, "win");
});
