/** Checks that the experiment harness itself is honest, and that the safety claims it relies on hold. */
import { describe, expect, it } from "vitest";
import { chaos, partition } from "../src/a4-faults.js";
import { claim, doubleClick, orphan, overdraft } from "../src/a3-invariants.js";
import { Mixed } from "../src/objects.js";
import { LimitWorld, load } from "../src/world.js";

describe("harness", () => {
  it("replays exactly from a seed", async () => {
    const f = () => chaos({ loss: 0.05, seed: 3 });
    expect(await f()).toEqual(await f());
  });

  it("a cut region hears nothing and is heard by nobody", async () => {
    const w = new LimitWorld(Mixed, { seed: 1, timeoutMs: 100 });
    await w.run(async () => {
      await w.client.reset({});
      w.cut.add("us-east");
      const s = await load(w, { ms: 500, rate: 50, weights: { eu: 1 }, pick: () => ({ op: "incr" }) });
      expect(s.every((q) => !q.out.ok)).toBe(true);
      w.cut.clear();
      await w.clock.sleep(500);
      expect((await w.call("eu", "incr")).ok).toBe(true);
    });
  });
});

describe("safety under faults", () => {
  it("a partition strands units but never sells one twice", async () => {
    for (const seed of [1, 2]) {
      const r = await partition({ region: "asia", cutMs: 10_000, rate: 400, units: 2000, timeoutMs: 1000, seed });
      expect(r).toMatchObject({ dup: 0 });
    }
  });

  it("losing 5% of internal messages breaks no invariant", async () => {
    for (let seed = 1; seed <= 5; seed++)
      expect(await chaos({ loss: 0.05, seed })).toMatchObject({ dupTokens: 0, oversold: 0, lostAdds: 0, lostSales: 0, dupIncr: 0, leaders: 1 });
  });
});

describe("invariants", () => {
  it("exclusive ops keep uniqueness, one-per-user, foreign keys and balances", async () => {
    expect((await claim("claimX", 1)).violations).toBe(0);
    expect((await doubleClick("book", 1)).violations).toBe(0);
    expect((await orphan("addKidX", 1)).violations).toBe(0);
    expect((await overdraft("transfer", 1)).violations).toBe(0);
  });

  it("the same rules coded as merge or escrow ops with a local check are violated", async () => {
    expect((await claim("claimM", 1)).violations).toBeGreaterThan(0);
    expect((await doubleClick("buy", 1)).violations).toBeGreaterThan(0);
    expect((await orphan("addKidM", 1)).violations).toBeGreaterThan(0);
    expect((await overdraft("withdrawM", 1)).violations).toBeGreaterThan(0);
  });
});
