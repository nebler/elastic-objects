import assert from "node:assert/strict";
import { test } from "node:test";
import { stageCost } from "./cost.mjs";
import { hintOf, honoured } from "./colos.mjs";
import { merge, pct } from "./hist.mjs";
import { STAGES } from "./stages.mjs";

test("percentiles from merged buckets are good to 5%", () => {
  const bucket = (ms) => (ms < 1 ? 0 : 1 + Math.floor(Math.log(ms) / Math.log(1.05)));
  const h = [{}, {}];
  for (let i = 1; i <= 1000; i++) h[i % 2][bucket(i)] = (h[i % 2][bucket(i)] ?? 0) + 1;
  for (const p of [0.1, 0.5, 0.99]) assert.ok(Math.abs(pct(merge(h), p) / (1000 * p) - 1) < 0.06, `${p}`);
});
test("a stage's plan fits under its own cap, and under the server's", () => {
  for (const [name, s] of Object.entries(STAGES)) {
    const sale = 5 * s.sale.rate * (10 + 2 * Math.max(s.sale.seconds / 3, 15 * s.sale.moves.length + 5) + (s.skew ? 150 : 0) + s.crashes * 2 + 5);
    const rest = 5 * (s.sellOut.rate * s.sellOut.seconds + s.budget.rate * s.budget.seconds) + 200 * s.sale.moves.length;
    const ceiling = s.ceiling ? 5 * s.ceiling.seconds * s.ceiling.rates.reduce((a, b) => a + b, 0) : 0;
    assert.ok(sale + rest + ceiling < 0.9 * s.maxOps, `${name}: ${sale + rest + ceiling} of ${s.maxOps}`);
    assert.ok(s.maxOps <= 3_000_000 && s.armMinutes <= 90);
  }
});
test("smoke costs less than a dollar even at its cap", () => assert.ok(stageCost(STAGES.smoke).total < 1));
test("an unknown data centre is not guessed", () => {
  assert.equal(hintOf("XXX"), "?");
  assert.equal(honoured("sa", "IAD"), false);
  assert.equal(honoured("eu", "AMS"), true);
  assert.equal(honoured("eu", null), null);
});
