/** Do the controls keep the rules, do they really move and copy, and are controls that lie caught? */
import assert from "node:assert/strict";
import { test } from "node:test";
import { drive } from "../../atlas/src/drive.js";
import { type Load, WORKLOADS } from "../../atlas/src/workloads.js";
import { ZERO } from "../../atlas/src/world.js";
import { type Options, Single } from "../src/controls.js";
import { CONTROLS, run } from "../src/systems.js";

const small: Load = { rate: 60, ms: 30_000 };
const by = (name: string) => WORKLOADS.find((w) => w.name === name)!;

for (const w of WORKLOADS)
  test(`${w.name}: the rule holds on the mover, the read copies and both, and every call is answered`, async () => {
    for (const name of ["mover", "replicas", "both"]) {
      const sys = CONTROLS[name]!(w, small, 1);
      const r = await run(w, small, name, 1, sys, false);
      assert.equal(r.failed, undefined);
      assert.deepEqual(r.result!.verdict.broken, [], name);
      assert.equal(r.result!.answered, 1, `${name}: ${JSON.stringify(r.result!.errors)}`);
      if (name !== "replicas") assert.ok(sys.objects[0]!.moves.some((m) => m.to === "asia"), `${name} never followed its callers`);
      // Each move costs a pause of at least the shortest round trip.
      for (const m of sys.objects[0]!.moves) assert.ok(m.pauseMs > 80, `a pause of ${m.pauseMs} ms`);
      if (name === "replicas" && w.read) {
        assert.equal(sys.objects[0]!.moves.length, 0);
        assert.ok(r.tails![w.read]!.p95 < 10, "reads are local");
        assert.ok(sys.objects[0]!.worstLag < 1000, `a copy was ${sys.objects[0]!.worstLag} ms behind`);
        // In the end every copy has every write that is on disk, and the same state as the writer.
        const home = sys.objects[0]!.home()!;
        for (const c of sys.objects[0]!.readers) {
          assert.ok(c.length >= home.safe, `${c.length} of ${home.safe}`);
          const final = c.logic.final();
          if (home.safe === home.log.length) assert.deepEqual(final, home.logic.final());
        }
      }
    }
  });

/** The move begins five seconds into the run, so that stock is left and all regions call. */
const lying = (name: string, lie: Options["lie"], o: Partial<Options> = {}) => {
  const w = by(name);
  const sys = new Single(1, w, small, { lie, ...o });
  const object = sys.objects[0]!;
  sys.clock.after(ZERO + 5000, () => void object.move(object.home()!, "asia"));
  return drive(sys, w, small, 1, false);
};

test("a forced move by an honest control breaks nothing", async () => {
  for (const w of WORKLOADS) assert.deepEqual((await lying(w.name, undefined, { startMs: 1000 })).verdict.broken, [], w.name);
});

// After the move the old home goes on serving callers whose router has not heard of the new one.
// Not the rate limit: demand is only 1.25 times the limit, and the atlas's judge allows a full bucket on top, so it cannot see this.
for (const w of WORKLOADS.filter((w) => w.name !== "rate limit"))
  test(`the judge of ${w.name} notices a mover with two homes at once`, async () => {
    assert.notDeepEqual((await lying(w.name, "two homes")).verdict.broken, []);
  });

// Writes that were acknowledged during the pre-copy are gone. Where the state is a budget, that is money spent twice.
for (const name of ["reactions", "game economy", "promo code", "credits wallet", "ad pacing"])
  test(`the judge of ${name} notices a move that forgets the writes made during the pre-copy`, async () => {
    // A slow start makes the pre-copy long enough to matter at this small load.
    assert.notDeepEqual((await lying(name, "forgets the tail", { startMs: 1000 })).verdict.broken, []);
  });

test("read copies whose stream stops, and that hide it, are seen", async () => {
  const stale = await lying("reactions", "stream stops", { copies: 1 });
  assert.ok(stale.verdict.stale! > 0.3, `stale reads: ${stale.verdict.stale}`);
  assert.notDeepEqual((await lying("presence", "stream stops", { copies: 1 })).verdict.broken, []);
});

test("the same seed gives the same run", async () => {
  const go = async () => {
    const r = await run(by("auction"), small, "both", 3, CONTROLS.both!(by("auction"), small, 3), false);
    delete (r.result as any).realMs;
    return r;
  };
  assert.deepEqual(await go(), await go());
});
