/**
 * Exact schedules that broke another library, or could break this one. The
 * first two are from plan/competitors.md: ThrottleKit 1.7.0's `federate()` let
 * ten concurrent checks through on a budget of one, and spent a grant twice
 * after its acknowledgement was lost.
 */
import { describe, expect, test } from "vitest";
import { REGIONS, world } from "./world.js";

const SEEDS = Array.from({ length: Math.max(4, Math.min(20, Number(process.env.SEEDS ?? 4))) }, (_, i) => i + 1);
type Fault = "request" | "reply" | null;

/** Drop the first `n` messages of one kind that `when` picks. */
function dropper(method: string, how: Fault, n: number) {
  const d = { on: false, dropped: 0, fault: (m: { from: string; to: string; method: string }): Fault => (d.on && m.method === method && d.dropped < n ? (d.dropped++, how) : null) };
  return d;
}

describe("ten concurrent reservations of one unit against a budget of one", () => {
  for (const where of ["one region", "five regions"] as const)
    for (const warm of [false, true])
      test(`${where}, ${warm ? "copies already there" : "cold"}`, async () => {
        for (const seed of SEEDS) {
          const x = world({ seed });
          await x.w.run(async () => {
            await x.create("a", { amount: 1 });
            if (warm) await x.warm("a");
            const out = await Promise.all(Array.from({ length: 10 }, (_, i) => x.service(where === "one region" ? 2 : i).reserve({ allowance: "a", call: `c${i}`, amount: 1 })));
            expect(out.filter((r) => r.granted), `seed ${seed}`).toHaveLength(1);
            expect(await x.service(3).reserve({ allowance: "a", call: "late", amount: 1 })).toMatchObject({ granted: false, reason: "exhausted" });
            expect(await x.books("a")).toMatchObject({ ok: true, problems: [], free: 0, held: 1 });
          });
        }
      });
});

describe("a lost acknowledgement gives nobody money twice", () => {
  test("the leader grants a region its share, and the answer is lost", async () => {
    for (const seed of SEEDS)
      for (const lost of [1, 2, 3]) {
        const d = dropper("borrow", "reply", lost);
        const x = world({ seed, fault: (m) => d.fault(m) });
        await x.w.run(async () => {
          await x.create("a", { amount: 1 });
          await x.warm("a");
          d.on = true;
          const first = await x.service(2).reserve({ allowance: "a", call: "first", amount: 1 });
          const second = await x.service(3).reserve({ allowance: "a", call: "second", amount: 1 });
          const rest = await Promise.all(REGIONS.map((_, i) => x.service(i).reserve({ allowance: "a", call: `r${i}`, amount: 1 })));
          expect(d.dropped).toBeGreaterThan(0);
          expect([first, second, ...rest].filter((r) => r.granted).length).toBeLessThanOrEqual(1);
          d.on = false;
          await x.sleep(5000);
          const b = await x.books("a");
          expect(b).toMatchObject({ ok: true, problems: [] });
          expect(b.free + b.held).toBe(1); // not lost either
        });
      }
  });

  test("the answer is lost, and the region that was granted the share restarts as well", async () => {
    for (const seed of SEEDS) {
      const d = dropper("borrow", "reply", 1);
      const x = world({ seed, fault: (m) => d.fault(m) });
      await x.w.run(async () => {
        await x.create("a", { amount: 3 });
        await x.warm("a");
        d.on = true;
        const going = x.service(2).reserve({ allowance: "a", call: "first", amount: 2 });
        while (!d.dropped && x.w.clock.now() < 30_000) await x.sleep(1);
        await x.sleep(45);
        const copy = [...x.w.nodes.keys()].find((n) => n.includes("/copy/eu"))!;
        x.w.crash(copy, 300);
        const out = await Promise.all([going, ...REGIONS.map((_, i) => x.service(i).reserve({ allowance: "a", call: `r${i}`, amount: 1 }))]);
        expect(d.dropped).toBe(1);
        await x.sleep(5000);
        const b = await x.books("a");
        expect(b, `seed ${seed}`).toMatchObject({ ok: true, problems: [] });
        expect(b.free + b.held + b.books.charged).toBe(3);
        expect((out[0]!.granted ? 2 : 0) + out.slice(1).filter((r) => r.granted).length).toBeLessThanOrEqual(3);
      });
    }
  });

  test("a refill or a top-up is done, its answer is lost, and it is asked for again", async () => {
    for (const seed of SEEDS) {
      let drop = false;
      let dropped = 0;
      const x = world({ seed, fault: (m) => (drop && m.method === "op" && ["tend", "topUp"].includes((m.args as any)?.op ?? (m.args as any)?.body?.op ?? (m.args as any)?.args?.op) && dropped++ % 2 === 0 ? "reply" : null) });
      await x.w.run(async () => {
        await x.create("a", { amount: 1, refill: { everyMs: 60_000 } });
        await x.warm("a");
        expect((await x.service(2).reserve({ allowance: "a", call: "c", amount: 1 })).granted).toBe(true);
        await x.sleep(60_000);
        drop = true;
        const out = [];
        for (let k = 0; k < 4; k++) out.push(...(await Promise.all(REGIONS.map((_, i) => x.service(i).reserve({ allowance: "a", call: `${k}-${i}`, amount: 1 })))));
        expect(out.filter((r) => r.granted), `seed ${seed}`).toHaveLength(1);
        await x.service(1).topUp("a", { ref: "inv", amount: 1 });
        await x.service(4).topUp("a", { ref: "inv", amount: 1 });
        expect(dropped).toBeGreaterThan(1);
        expect(await x.books("a")).toMatchObject({ ok: true, free: 1, books: { minted: 3 } });
      });
    }
  });

  test("a region hands its share back, and the acknowledgement is lost", async () => {
    for (const seed of SEEDS) {
      const d = dropper("gossip", "reply", 6);
      const x = world({ seed, config: { retireAfterMs: 1500, spawnOpsPerSec: 0.5 }, fault: (m) => d.fault(m) });
      await x.w.run(async () => {
        await x.create("a", { amount: 1000 });
        await x.warm("a");
        await x.service(2).reserve({ allowance: "a", call: "c", amount: 1 }); // eu now has a share
        d.on = true;
        await x.sleep(8000);
        expect(d.dropped).toBe(6);
        const all = await Promise.all(Array.from({ length: 30 }, (_, i) => x.service(i).reserve({ allowance: "a", call: `x${i}`, amount: 100 })));
        expect(all.filter((r) => r.granted).length, `seed ${seed}`).toBeLessThanOrEqual(9);
        expect(await x.books("a")).toMatchObject({ ok: true, problems: [] });
      });
    }
  });
});

test("clocks 100 ms apart at the edge of a period: two per period, whoever asks", async () => {
  for (const seed of SEEDS) {
    const x = world({ seed, clockErrorMs: (name) => (/\/(leader|copy)\/(eu|asia)/.test(name) ? -100 : 0) });
    await x.w.run(async () => {
      const create = x.w.clock.now();
      await x.create("a", { amount: 2, refill: { everyMs: 30_000 } });
      expect(create).toBeLessThan(30_000);
      await x.warm("a");
      let granted = 0;
      // Before, around and after the edge; the leader moves to a region with a slow clock in between.
      await x.sleep(29_950 - x.w.clock.now());
      const ask = async () => {
        const out = await Promise.all(REGIONS.map((_, i) => x.service(i).reserve({ allowance: "a", call: "c", amount: 1 })));
        granted += out.filter((r) => r.granted).length;
      };
      await ask();
      await x.objects.admin("a").moveLeader("eu");
      while (x.w.clock.now() < 32_000) await ask();
      const b = await x.books("a");
      expect(b, `seed ${seed}`).toMatchObject({ ok: true, problems: [] });
      expect(granted).toBe(b.books.minted);
      expect(granted).toBeLessThanOrEqual(4);
    });
  }
});

test("a caller that stalls after its hold expired is still covered (onExpire: charge)", async () => {
  const x = world();
  await x.w.run(async () => {
    await x.create("a", { amount: 10 });
    const r = await x.service(1).reserve({ allowance: "a", call: "slow", amount: 10, ttlMs: 1000 });
    await x.sleep(5000);
    await x.objects.get("a", { region: "eu" }).tend({});
    // The money of the stalled call has gone to nobody, so sending it now cannot overspend.
    expect(await x.service(2).reserve({ allowance: "a", call: "other", amount: 1 })).toMatchObject({ granted: false });
    await x.service(1).settle({ hold: (r as { hold: string }).hold, used: 10 });
    expect(await x.books("a")).toMatchObject({ ok: true, books: { charged: 10, debt: 0 } });
  });
});

test("the last funded call: two of 75 against 100, the winner costs 40, then exactly 60 more", async () => {
  for (const seed of SEEDS) {
    const x = world({ seed });
    await x.w.run(async () => {
      await x.create("a", { amount: 100 });
      await x.warm("a");
      const two = await Promise.all([1, 3].map((i) => x.service(i).reserve({ allowance: "a", call: `c${i}`, amount: 75 })));
      const won = two.filter((r) => r.granted);
      expect(won).toHaveLength(1);
      const { hold } = won[0] as { hold: string };
      await x.service(2).settle({ hold, used: 40 });
      expect((await x.service(4).settle({ hold, used: 40 })).settled).toBe(true);
      expect((await x.service(4).settle({ hold, used: 41 })).settled).toBe(false);
      await x.sleep(200); // a copy that was told "none left" repeats it for 100 ms
      const more = await Promise.all(Array.from({ length: 70 }, (_, i) => x.service(i).reserve({ allowance: "a", call: `m${i}`, amount: 1 })));
      expect(more.filter((r) => r.granted).length).toBeLessThanOrEqual(60);
      await x.sleep(200);
      let late = 0;
      while ((await x.service(0).reserve({ allowance: "a", call: "late", amount: 1 })).granted) late++;
      expect(more.filter((r) => r.granted).length + late).toBe(60);
      expect(await x.books("a")).toMatchObject({ ok: true, problems: [], free: 0, held: 60, books: { charged: 40 } });
    });
  }
});
