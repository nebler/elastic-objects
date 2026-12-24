/**
 * Minimal reproductions of the runtime bugs in BUGS.md. Each test asserts the
 * behaviour we want, so it FAILS while the bug exists. `npm run bugs`.
 */
import { describe, expect, it } from "vitest";
import { Mixed, Pool } from "../../src/objects.js";
import { Probe } from "../../src/a6-staleness.js";
import { chaos } from "../../src/a4-faults.js";
import { LimitWorld, UNIFORM, load, pct } from "../../src/world.js";

const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const get = () => ({ op: "get" });

describe("BUGS.md", () => {
  it("B1: a region with a live copy keeps serving reads when the directory is unreachable", async () => {
    const w = new LimitWorld(Mixed, { seed: 1, config: PIN });
    await w.run(async () => {
      await w.client.reset({});
      await w.leader().spawnCopy("eu");
      await load(w, { ms: 1000, rate: 5, weights: { eu: 1 }, pick: get });
      w.cut.add("us-east");
      const s = await load(w, { ms: 20_000, rate: 2, weights: { eu: 1 }, pick: get });
      expect(s.filter((q) => !q.out.ok).length).toBe(0);
    });
  });

  it("B2: a read with a copy in its own region does not wait for the directory", async () => {
    const w = new LimitWorld(Mixed, { seed: 1, config: PIN });
    await w.run(async () => {
      await w.client.reset({});
      await w.leader().spawnCopy("asia");
      await w.call("asia", "get");
      const s = await load(w, { ms: 20_000, rate: 2, weights: { asia: 1 }, pick: get });
      expect(pct(s.map((q) => q.ms), 0.5)).toBeLessThan(20);
    });
  });

  it("B3: an order for 16 is filled while 16 units are free and nobody else is buying", async () => {
    const w = new LimitWorld(Pool, { seed: 1, config: PIN });
    await w.run(async () => {
      await w.client.reset({ units: 16 });
      await w.leader().spawnCopy("eu");
      await w.clock.sleep(3000);
      let got = 0;
      for (let i = 0; i < 20 && !got; i++) {
        const o = await w.call("eu", "buy", { n: 16 });
        got = o.ok ? ((o.value as any).tokens?.length ?? 0) : 0;
        await w.clock.sleep(1000);
      }
      expect(got).toBe(16);
    });
  });

  it("B4: one unreachable copy does not freeze everyone else's purchases", async () => {
    // The call to the cut region hangs, as a TCP connection into a partition does.
    const w = new LimitWorld(Pool, { seed: 1, timeoutMs: Infinity, config: PIN });
    await w.run(async () => {
      await w.client.reset({ units: 40 });
      for (const r of ["eu", "asia"]) await w.leader().spawnCopy(r);
      await w.clock.sleep(2000);
      w.cut.add("asia");
      void w.clock.sleep(30_000).then(() => w.cut.delete("asia"));
      const s = await load(w, { ms: 5000, rate: 20, weights: { eu: 1, "us-east": 1 }, pick: () => ({ op: "buy" }) });
      expect(Math.max(...s.map((q) => q.ms))).toBeLessThan(5000);
    });
  });

  it("B5: reported staleness is never less than the truth when a clock is slow", async () => {
    const w = new LimitWorld(Mixed, { seed: 1, skewMs: { eu: -5000 }, config: PIN });
    await w.run(async () => {
      await w.client.reset({});
      await w.leader().spawnCopy("eu");
      await load(w, { ms: 2000, rate: 20, weights: { eu: 1 }, pick: get });
      w.cut.add("eu");
      await w.clock.sleep(4000);
      const o = await w.call("eu", "get");
      expect(o.ok ? o.stalenessMs! : -1).toBeGreaterThanOrEqual(4000);
    });
  });

  it("B6: a read inside maxStalenessMs shows every write acknowledged before that", async () => {
    const w = new LimitWorld(Probe, { seed: 1, config: { ...PIN, gossipMs: 900 } });
    await w.run(async () => {
      await w.client.reset({});
      for (const r of ["eu", "asia"]) await w.leader().spawnCopy(r);
      let bad = 0;
      for (let i = 0; i < 60; i++) {
        const a = await w.call("asia", "add");
        const want = (w.nodes.get((a as any).served) as any).state.c[(a as any).served];
        const t0 = w.clock.now();
        while (w.clock.now() - t0 < 1000) (await w.call("eu", "snap"), await w.clock.sleep(20));
        const o = await w.call("eu", "snap");
        // The write is more than 1,000 ms old and the read claims to be fresher than that.
        if (o.ok && o.stalenessMs! <= 1000 && ((o.value as any).c[(a as any).served] ?? 0) < want) bad++;
        await w.clock.sleep(w.rand() * 500);
      }
      expect(bad).toBe(0);
    });
  });

  it("B7: moving the leader pauses exclusive ops for about one round trip", async () => {
    const w = new LimitWorld(Mixed, { seed: 1, jitter: 0, config: PIN });
    await w.run(async () => {
      await w.client.reset({});
      await w.client.moveLeader("eu");
      await w.client.moveLeader("asia"); // eu ↔ asia is 210 ms; the directory is in us-east
      const pause = Number(/paused (\d+)/.exec(w.events("leader_move").pop()!.detail)![1]);
      expect(pause).toBeLessThan(210 * 1.25);
    });
  });

  it("B8: a cold object stops its timers, so its Durable Object can hibernate", async () => {
    const w = new LimitWorld(Mixed, { seed: 1 });
    await w.run(async () => {
      await w.client.reset({});
      await w.call("us-east", "get");
      await w.clock.sleep(60_000);
      let ticks = 0;
      const L = w.leader() as any;
      const orig = L.tick.bind(L);
      L.tick = () => (ticks++, orig());
      await w.clock.sleep(60_000);
      expect(ticks).toBeLessThan(10);
    });
  });

  for (const [id, m] of [["B9", "gossip"], ["B10", "prepare"], ["B11", "init"]] as const)
    it(`${id}: a late duplicate of \`${m}\` neither loses acknowledged writes nor sells a unit twice`, async () => {
      let lost = 0, dup = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const r = await chaos({ dup: { [m]: m === "gossip" ? 0.1 : 1 }, seed });
        lost += Math.max(0, r.lostAdds) + r.lostSales;
        dup += r.dupIncr + r.dupTokens;
      }
      expect({ lost, dup }).toEqual({ lost: 0, dup: 0 });
    });

  it("B12: a borrow whose answer dies in a partition does not lose its units", async () => {
    for (const seed of [2, 5]) {
      const w = new LimitWorld(Pool, { seed, timeoutMs: 1000 });
      await w.run(async () => {
        await w.client.reset({ units: 2000 });
        await load(w, { ms: 2000, rate: 250, weights: UNIFORM, pick: () => ({ op: "sold" }) });
        void w.clock.sleep(3000).then(() => w.cut.add("asia")).then(() => w.clock.sleep(10_000)).then(() => w.cut.delete("asia"));
        await load(w, { ms: 18_000, rate: 400, weights: UNIFORM, pick: () => ({ op: "buy" }) });
        await w.clock.sleep(10_000);
        const a = (await w.client.audit())!;
        expect(Object.keys(a.state.sold).length + a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0)).toBe(2000);
      });
    }
  });

  it("B13: reads and merges route around a copy that never comes back", async () => {
    const w = new LimitWorld(Mixed, { seed: 1 });
    await w.run(async () => {
      await w.client.reset({});
      const mix = () => ({ op: w.rand() < 0.5 ? "incr" : "get" });
      await load(w, { ms: 3000, rate: 30, weights: { eu: 1 }, pick: mix });
      w.kill(w.copies("eu")[0]!.name, Infinity);
      await load(w, { ms: 15_000, rate: 30, weights: { eu: 1 }, pick: mix });
      const s = (await load(w, { ms: 5000, rate: 30, weights: { eu: 1 }, pick: mix })).filter((q) => q.op === "get");
      expect(s.filter((q) => !q.out.ok).length / s.length).toBe(0);
    });
  });
});
