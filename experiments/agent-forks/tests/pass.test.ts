import { describe, expect, it } from "vitest";
import { comesBack, forkBomb, onPassBoard } from "../src/small.js";

describe("passes", () => {
  it("a family of copies cannot spend more than the pass it came from", async () => {
    const r = await forkBomb(3);
    expect(r.spentWithLimitInMemory).toBeGreaterThan(1500);
    expect(r.spentWithSplitPass).toBeLessThanOrEqual(300);
    expect(r.spentWithSplitPass).toBeGreaterThan(200);
  });

  it("what a dead child held is back with its parent after the lease, except its last draw", async () => {
    const r = await comesBack();
    expect(r.cameBackCents).toBe(188);
    expect(r.afterSeconds).toBeGreaterThanOrEqual(30);
    expect(r.afterSeconds).toBeLessThan(32);
  });

  it("an older self cannot use the lease of a later one; the one that takes over gets task and money, once", async () => {
    await onPassBoard(1, 1000, async (_, c) => {
      const at = c.get("b", { region: "eu" });
      await at.open({ pass: "p1", cents: 100 });
      const { hold } = (await at.claim({ pass: "p1" })) as any;
      expect(hold).toMatchObject({ taskId: "t0" });
      const heir = await at.split({ from: "p1", to: "p2", of: 2, close: true });
      expect(heir).toMatchObject({ left: 100, hold: { taskId: "t0", fence: hold.fence + 1 } });
      expect(await at.finish({ pass: "p1", used: 0, taskId: "t0", fence: hold.fence, done: true })).toEqual({ ok: false, why: "gone" });
      // The same snapshot is restored a second time.
      expect(await at.split({ from: "p1", to: "p3", of: 2, close: true })).toMatchObject({ left: 50, hold: null });
      expect(await at.finish({ pass: "p2", used: 0, taskId: "t0", fence: heir.hold!.fence, done: true })).toMatchObject({ accepted: true });
      const p = (await c.admin("b").audit())!;
      expect(p.consistent).toBe(true);
      expect((p.state as any).passes.get("p2").left + (p.state as any).passes.get("p3").left).toBe(100);
    });
  });

  it("a copy that nobody announced is found at its first call with an old number", async () => {
    await onPassBoard(1, 1000, async (_, c) => {
      const [a, b] = [c.get("b", { region: "eu" }), c.get("b", { region: "asia" })];
      await a.open({ pass: "p", cents: 100 });
      const draw = { pass: "p", seq: 0, used: 0, cents: 12, chunk: 0 };
      expect(await a.draw(draw, { key: "x1" })).toEqual({ ok: true, seq: 1 });
      expect(await a.draw(draw, { key: "x1" })).toEqual({ ok: true, seq: 1 }); // a repeat
      expect(await b.draw(draw, { key: "x2" })).toEqual({ ok: false, why: "copy" }); // a copy
      expect(await b.split({ from: "p", to: "q", of: 2, close: false })).toMatchObject({ left: 44, hold: null });
    });
  });
});
