import { explore } from "../../../runtime/src/testing.js";
import { describe, expect, test } from "vitest";
import { Allowance, KEEP_RECEIPTS_MS, type Receipt, refusalOf } from "../src/allowance.js";
import { guarded, NotBilled } from "../src/client.js";
import { periodAt } from "../src/period.js";
import { REGIONS, world } from "./world.js";

const granted = <T extends { granted: boolean }>(r: T) => {
  if (!r.granted) throw new Error(`refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { granted: true }>;
};
const run = (f: (x: ReturnType<typeof world>) => Promise<void>, opts: Parameters<typeof world>[0] = {}, maxMs?: number) => {
  const x = world(opts);
  return x.w.run(() => f(x), maxMs);
};

describe("one hold", () => {
  test("settling gives the rest back, once, however often it is sent", () =>
    run(async ({ create, service, books }) => {
      await create("a", { amount: 1000 });
      const r = granted(await service(2).reserve({ allowance: "a", call: "c", amount: 600 }));
      expect(await service(3).reserve({ allowance: "a", call: "d", amount: 600 })).toMatchObject({ granted: false, reason: "exhausted" });
      const all = await Promise.all([0, 1, 2, 3, 4].map((i) => service(i).settle({ hold: r.hold, used: 100 })));
      for (const s of all) expect(s).toMatchObject({ settled: true, charge: 100, uncovered: 0 });
      expect(await service(1).settle({ hold: r.hold, used: 90 })).toMatchObject({ settled: false, problems: [expect.stringContaining("conflict")] });
      expect(await service(1).release({ hold: r.hold })).toMatchObject({ settled: false });
      const b = await books("a");
      expect(b).toMatchObject({ ok: true, free: 900, held: 0, books: { charged: 100, debt: 0 } });
    }));

  test("a release and a settle at the same time: one wins", () =>
    run(async ({ create, service, books }) => {
      await create("a", { amount: 1000 });
      const r = granted(await service(2).reserve({ allowance: "a", call: "c", amount: 600 }));
      const [s, f] = await Promise.all([service(4).settle({ hold: r.hold, used: 100 }), service(3).release({ hold: r.hold })]);
      expect([s.settled, f.settled].filter(Boolean)).toHaveLength(1);
      const b = await books("a");
      expect(b.ok).toBe(true);
      expect(b.free).toBe(s.settled ? 900 : 1000);
    }));

  test("expired: charged in full, and a late settle corrects it once", () =>
    run(async ({ create, service, sleep, objects, books }) => {
      await create("a", { amount: 1000 });
      const r = granted(await service(2).reserve({ allowance: "a", call: "c", amount: 600, ttlMs: 1000 }));
      await sleep(5000);
      const all = await Promise.all(REGIONS.map((region) => objects.get("a", { region }).tend({})));
      expect(all.reduce((n, t) => n + t.expired, 0)).toBe(1);
      expect(await books("a")).toMatchObject({ ok: true, free: 400, books: { charged: 600, expired: 1 } });
      await Promise.all([service(0).settle({ hold: r.hold, used: 250 }), service(1).settle({ hold: r.hold, used: 250 })]);
      expect(await service(1).release({ hold: r.hold })).toMatchObject({ settled: false });
      const b = await books("a");
      expect(b).toMatchObject({ ok: true, problems: [], free: 750, held: 0, books: { charged: 250, expired: 0 } });
    }));

  test("expired with onExpire refund: the money is back, and a late settle still counts", () =>
    run(async ({ create, service, sleep, books }) => {
      await create("a", { amount: 1000, onExpire: "refund" });
      const r = granted(await service(2).reserve({ allowance: "a", call: "c", amount: 600, ttlMs: 1000 }));
      await sleep(2000);
      // Nobody calls `tend`: the caller who would be refused does.
      const second = granted(await service(3).reserve({ allowance: "a", call: "d", amount: 900 }));
      expect(await service(2).settle({ hold: r.hold, used: 500 })).toMatchObject({ settled: true, charge: 500, uncovered: 500 });
      expect(await service(4).reserve({ allowance: "a", call: "e", amount: 1 })).toMatchObject({ granted: false, reason: "in_debt" });
      await service(3).settle({ hold: second.hold, used: 300 });
      expect(await books("a")).toMatchObject({ ok: true, free: 200, books: { charged: 800, debt: 0, uncovered: 500 } });
    }));

  test("more than was held: taken from the rest, and debt after that, which new money pays first", () =>
    run(async ({ create, service, books }) => {
      await create("a", { amount: 1000 });
      const r = granted(await service(2).reserve({ allowance: "a", call: "c", amount: 500 }));
      expect(await service(2).settle({ hold: r.hold, used: 800 })).toMatchObject({ charge: 800, uncovered: 0 });
      const q = granted(await service(1).reserve({ allowance: "a", call: "d", amount: 200 }));
      expect(await service(2).settle({ hold: q.hold, used: 230 })).toMatchObject({ charge: 230, uncovered: 30 });
      expect(await books("a")).toMatchObject({ ok: true, free: 0, books: { charged: 1030, debt: 30 } });
      const twice = await Promise.all([0, 1, 2].map((i) => service(i).topUp("a", { ref: "invoice-1", amount: 100 })));
      expect(twice.every((t) => t.added)).toBe(true); // a repeat with the same key gets the first answer
      expect(await books("a")).toMatchObject({ ok: true, free: 70, books: { minted: 1100, debt: 0, uncovered: 30 } });
      await expect(service(0).topUp("a", { ref: "invoice-1", amount: 5 })).rejects.toThrow();
    }));

  test("holds above the runtime's limit for one take", () =>
    run(async ({ create, service, books }) => {
      await create("a", { amount: 7_500_000 });
      const r = granted(await service(3).reserve({ allowance: "a", call: "c", amount: 5_200_000 }));
      expect(await service(3).reserve({ allowance: "a", call: "d", amount: 2_400_000 })).toMatchObject({ granted: false, reason: "exhausted" });
      await service(1).settle({ hold: r.hold, used: 1 });
      expect(await books("a")).toMatchObject({ ok: true, free: 7_499_999 });
    }));

  test("nonsense is refused and changes nothing", () =>
    run(async ({ create, service, objects, books }) => {
      await create("a", { amount: 1000 });
      for (const amount of [0, -5, 1.5, NaN, 1e12]) await expect(service(0).reserve({ allowance: "a", call: "c", amount })).rejects.toThrow();
      await expect(service(0).settle({ hold: "junk", used: 1 })).rejects.toThrow();
      const r = granted(await service(0).reserve({ allowance: "a", call: "c", amount: 10 }));
      for (const used of [-1, 0.5, NaN]) await expect(service(0).settle({ hold: r.hold, used })).rejects.toThrow();
      const o = objects.get("a", { region: "eu" });
      expect(refusalOf(await o.settle({ items: [{ hold: "1.1", used: -4 }] }).catch((e) => e))).toBe("bad_request");
      expect(await o.settle({ items: [{ hold: "1.99999", used: 4 }] })).toEqual([{ status: "unknown_hold" }]);
      expect(await service(0).reserve({ allowance: "nobody", call: "c", amount: 1 })).toMatchObject({ granted: false, reason: "not_found" });
      expect(await books("a")).toMatchObject({ ok: true, free: 990, held: 10 });
    }));
});

describe("refill", () => {
  test("a new period raises what is free to the limit, without a cron and without asking the copies", () =>
    run(async ({ create, service, sleep, warm, w, books }) => {
      await create("a", { amount: 1000, refill: { everyMs: 60_000 } });
      await warm("a");
      const old = granted(await service(1).reserve({ allowance: "a", call: "old", amount: 700 }));
      granted(await service(2).reserve({ allowance: "a", call: "x", amount: 300 }));
      expect(await service(3).reserve({ allowance: "a", call: "y", amount: 1 })).toMatchObject({ granted: false });
      await sleep(60_000);
      // One copy is down. Exact methods would wait for it; this does not.
      const down = [...w.nodes.keys()].find((n) => n.includes("/copy/sa"))!;
      w.crash(down);
      granted(await service(3).reserve({ allowance: "a", call: "new", amount: 1000 }));
      expect(await service(2).reserve({ allowance: "a", call: "z", amount: 1 })).toMatchObject({ granted: false });
      // The old period's change does not come back into the new one.
      await service(1).settle({ hold: old.hold, used: 100 });
      expect(await service(2).reserve({ allowance: "a", call: "z", amount: 1 })).toMatchObject({ granted: false });
      w.restart(down);
      await sleep(3000);
      expect(await books("a")).toMatchObject({ ok: true, problems: [], free: 0, books: { minted: 2000, lapsed: 600 } });
    }));

  test("callers who race into a new period refill it once", () =>
    run(async ({ create, service, sleep, warm, books }) => {
      await create("a", { amount: 1000, refill: { everyMs: 60_000 } });
      await warm("a");
      for (let p = 0; p < 4; p++) {
        const out = await Promise.all(Array.from({ length: 50 }, (_, i) => service(i).reserve({ allowance: "a", call: `${p}-${i}`, amount: 100 })));
        expect(out.filter((r) => r.granted).length).toBeLessThanOrEqual(10);
        expect(out.filter((r) => r.granted).length).toBeGreaterThanOrEqual(8);
        await sleep(60_000);
      }
      const b = await books("a");
      expect(b).toMatchObject({ ok: true, problems: [] });
      expect(b.books.minted).toBeLessThanOrEqual(4000);
    }));

  test("calendar months", () => {
    expect(periodAt({ every: "month" }, Date.UTC(2026, 11, 31, 23, 59))).toEqual({ n: 2026 * 12 + 11, endsAt: Date.UTC(2027, 0, 1) });
  });
});

describe("several allowances per call", () => {
  test("org, team and key each keep their cap, and a refusal gives the others back", () =>
    run(async ({ create, service, sleep, books }) => {
      await create("org", { amount: 1000 });
      await create("key", { amount: 300 });
      const out = await Promise.all(Array.from({ length: 20 }, (_, i) => service(i).reserve({ allowance: ["org", "key"], call: `c${i}`, amount: 50 })));
      const won = out.filter((r) => r.granted);
      expect(won.length).toBeLessThanOrEqual(6);
      await Promise.all(won.map((r, i) => service(i).settle({ hold: granted(r).hold, used: 50 })));
      await sleep(3000);
      const [org, key] = [await books("org"), await books("key")];
      expect(org).toMatchObject({ ok: true, held: 0, books: { charged: 50 * won.length } });
      expect(key).toMatchObject({ ok: true, held: 0, books: { charged: 50 * won.length } });
      // What was left is usable: nothing is stuck.
      granted(await service(1).reserve({ allowance: "org", call: "rest", amount: 1000 - 50 * won.length }));
    }));
});

describe("receipts", () => {
  test("exported and forgotten entries still reconcile, and a closed hold never opens again", () =>
    run(async ({ create, service, sleep, books, objects, warm }) => {
      await create("a", { amount: 100_000 });
      await warm("a");
      const slow = granted(await service(0).reserve({ allowance: "a", call: "slow", amount: 1000, ttlMs: 3_000_000 }));
      const holds: string[] = [];
      for (let i = 0; i < 150; i++) {
        const r = granted(await service(0).reserve({ allowance: "a", call: `c${i}`, amount: 100 })); // the region of the slow one, whose record keeps later ones on record
        holds.push(r.hold);
        await service(i + 1).settle({ hold: r.hold, used: i % 90 });
      }
      const exported = [];
      for (let after = 0; ; ) {
        const p = await service(0).page("a", after, 40);
        exported.push(...p.entries);
        after = p.entries.at(-1)?.seq ?? after;
        if (!p.more) break;
      }
      expect(exported.map((e) => e.seq)).toEqual(Array.from({ length: 151 }, (_, i) => i + 1));
      expect(await service(0).forget("a", 151)).toEqual({ forgotten: 0 }); // too young
      await sleep(KEEP_RECEIPTS_MS + 1);
      const { forgotten } = await service(0).forget("a", 151);
      expect(forgotten).toBeGreaterThan(100);
      const free = (await books("a", exported)).free;
      for (const h of holds) await objects.get("a", { region: "eu" }).settle({ items: [{ hold: JSON.parse(atob(h.replaceAll("-", "+").replaceAll("_", "/")))[0][1], used: 0 }] });
      const b = await books("a", exported);
      expect(b).toMatchObject({ ok: true, problems: [], held: 1000, free });
      await service(4).settle({ hold: slow.hold, used: 1 });
      const p = await service(0).page("a", 151);
      expect(await books("a", [...exported, ...p.entries])).toMatchObject({ ok: true, held: 0 });
      expect((p.entries[0] as Receipt).call).toBe("slow");
    }, {}, 2_000_000));
});

test("guarded: settles, releases what was not billed, and charges in full when nobody knows", () =>
  run(async ({ create, service, books }) => {
    await create("a", { amount: 1000 });
    const call = { allowance: "a", call: "c", amount: 300 };
    const ok = await guarded(service(1), call, async () => ({ value: "hi", used: 20 }));
    expect(ok.ok && (await ok.settled).charge).toBe(20);
    await expect(guarded(service(2), call, async () => Promise.reject(new NotBilled("429")))).rejects.toThrow("429");
    await expect(guarded(service(3), call, async () => Promise.reject(new Error("connection reset")))).rejects.toThrow("reset");
    expect(await books("a")).toMatchObject({ ok: true, free: 680, held: 0, books: { charged: 320 } });
  }));

test("explore finds no pair of calls that goes wrong when copies run them apart", async () => {
  const pick = <T>(rand: () => number, xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const r = await explore(Allowance, {
    params: { amount: 40 },
    calls: {
      reserve: (rand) => ({ token: pick(rand, ["t1", "t2", "t3"]), call: "c", amount: pick(rand, [1, 10, 30]), ttlMs: pick(rand, [1, 1000]) }),
      // Not `release` by token: it cannot see a hold that has not reached the leader. That hold stays, and expires.
      settle: () => ({ items: [{ hold: "1.1", used: 5 }] }),
      topUp: (rand) => ({ ref: pick(rand, ["a", "b"]), amount: 7 }),
      tend: () => ({}),
      forget: () => ({ through: 100 }),
      page: () => ({ after: 0, limit: 10 }),
      status: () => ({}),
    },
    rule: (s) => {
      const b = s.books.value();
      const closed = new Set([...s.entries.entries()].map(([k]) => k));
      const held = [...s.holds.entries()].flatMap(([, l]) => l.value()).filter((h) => !closed.has(h.id)).reduce((n, h) => n + h.amount, 0);
      return s.free.value() + held + b.charged + b.lapsed === b.minted + b.debt;
    },
  });
  expect(r.report).toBe("");
});
