/** Does the table find what is known to be wrong, stay quiet about what is right, and agree with the repository's own checker? */
import assert from "node:assert/strict";
import { test } from "node:test";
import { explore } from "@rt/testing.js";
import { derive } from "../src/derive.js";
import { type Named, SUBJECTS } from "../src/subjects.js";
import { VARIANTS } from "../src/variants.js";

const by = (id: string) => SUBJECTS.find((s) => s.id === id)!;
/** The same pools of arguments for `explore`. */
const asked = (s: Named, seed = 1) => ({
  params: s.params as any, rule: s.rule, seed, pairs: 60, runs: 6,
  calls: Object.fromEntries(Object.entries(s.calls).filter(([m]) => (s.def.methods as any)[m].class !== "read").map(([m, args]) => [m, (r: () => number) => args[Math.floor(r() * args.length)]])) as any,
});

test("the three objects that are wrong on purpose are found, with two calls", () => {
  for (const [id, m] of [["PromoWrong", "claim"], ["ReactionsWrong", "react"], ["OnePerUser, wrong", "buy"]] as const) {
    const t = derive(by(id));
    assert.equal(t.labels[m], "merge");
    assert.equal(t.derived[m], "exclusive");
    const p = t.pairs.find((q) => q.conflict.length)!;
    assert.deepEqual(p.witness[p.conflict[0]!]!.before, [], id);
  }
});

test("the ticket sale and the fixed one-per-user keep their labels", () => {
  for (const id of ["TicketSale", "OnePerUser, right", "Economy", "Wallet"]) {
    const t = derive(by(id));
    assert.deepEqual(t.derived, t.labels, id);
  }
});

test("a close that notes the tally needs one copy to be ahead", () => {
  const t = derive(by("Poll"));
  assert.ok(t.onlyByBranches.includes("closeNow"));
  assert.equal(t.derived.vote, "merge");
});

test("with another field six exclusives are merges, and `explore` agrees on the real runtime", async () => {
  for (const v of VARIANTS) {
    const t = derive(v);
    assert.deepEqual([...new Set(Object.values(t.derived))], ["merge"], v.id);
    const r = await explore(v.def, asked(v));
    assert.equal(r.report, "", v.id);
  }
});

test("what `explore` says today: it finds the late stamp of the allowance, and not the written-down refusal", async () => {
  const late = await explore(by("Allowance, with refill").def, { ...asked(by("Allowance, with refill")), pairs: 200 });
  const refusal = await explore(by("Allowance, benchmark").def, asked(by("Allowance, benchmark")));
  assert.equal(refusal.ok, true);
  console.log(`# the late stamp: ${late.ok ? "not found" : "found"} by explore`);
  assert.equal(derive(by("Allowance, benchmark")).derived.settle, "exclusive");
});
