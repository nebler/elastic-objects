import { world } from "./kit/elastic.js";
import { REGIONS } from "./kit/world.js";
import { object } from "./object.js";

const BADGES = ["a", "b", "__proto__", "d"];
const W = 1; // writers per badge: one at a time, so that the truth is known
let failures = 0;
const fail = (m: string) => { if (failures++ < 10) console.log("FAIL", m); };

// 1. Latency and plain behaviour, nothing wrong.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    for (const r of REGIONS) {
      const lat: Record<string, number> = {};
      const time = async (op: string, args: unknown, read = false) => {
        const t = w.now();
        const a = await w.call(r, op, args, { read });
        lat[op] = w.now() - t;
        return a;
      };
      await time("grant", { badge: r });
      const s = await time("swipe", { badge: r }, true);
      if (!s.open) fail("granted does not open");
      await time("revoke", { badge: r });
      if ((await time("swipe", { badge: r }, true)).open) fail("revoked opens");
      await w.sleep(2000);
      await time("active", {}, true);
      console.log(r, JSON.stringify(lat));
    }
    await w.call("asia", "grant", { badge: "z" });
    await w.sleep(5100);
    for (const r of REGIONS) {
      const a = JSON.stringify(await w.call(r, "active", {}, { read: true }));
      if (a !== '{"badges":["z"]}') fail(`active ${r} ${a}`);
    }
  });
}

// 2. Faults and crashes. Per badge: a model of what a swipe or `active` may say.
let swipes = 0, actives = 0, unanswered = 0;
for (let seed = 1; seed <= 40; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    // history per badge of writes: start, end (Infinity while unknown), value
    const hist = new Map<string, { s: number; e: number; v: boolean }[]>(BADGES.map((b) => [b, []]));
    /** Could `v` be the value at some moment in [from, to]? */
    const possible = (b: string, v: boolean, from: number, to: number) => {
      const h = hist.get(b)!;
      // A write is surely overwritten before `from` if a later write started after it ended and ended before `from`.
      const cands = [{ s: -1, e: -1, v: false }, ...h].filter((x) => x.s <= to);
      return cands.some((x) => x.v === v && !h.some((y) => y.s > x.e && y.e < from));
    };
    const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
    const writers = BADGES.map(async (b) => {
      for (let i = 0; i < 12 * W; i++) {
        const v = w.rand() < 0.5;
        const rec = { s: w.now(), e: Infinity, v };
        hist.get(b)!.push(rec);
        const key = w.newKey(), region = pick(REGIONS);
        try {
          await w.call(region, v ? "grant" : "revoke", { badge: b }, { key });
          rec.e = w.now();
          if (w.rand() < 0.3) void w.call(region, v ? "grant" : "revoke", { badge: b }, { key, again: true }).catch(() => {});
        } catch { unanswered++; }
        await w.sleep(w.rand() * 1500);
      }
    });
    const doors = Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 40; i++) {
        const region = pick(REGIONS), from = w.now();
        try {
          if (w.rand() < 0.6) {
            const b = pick(BADGES);
            const r = await w.once(region, "swipe", { badge: b });
            swipes++;
            if (!possible(b, r.open, from, w.now())) fail(`seed ${seed} swipe ${b} ${r.open} at ${from}`);
          } else {
            const r = await w.once(region, "active", {});
            actives++;
            for (const b of BADGES) if (!possible(b, r.badges.includes(b), from - 5000, w.now())) fail(`seed ${seed} active ${b} at ${from}`);
          }
        } catch {}
        await w.sleep(w.rand() * 700);
      }
    });
    const chaos = (async () => {
      for (let i = 0; i < 4; i++) {
        await w.sleep(2000 + w.rand() * 5000);
        w.crash(pick(REGIONS), 1000 + w.rand() * 1000);
      }
    })();
    await Promise.all([...writers, ...doors, chaos]);
    // Calm: everything is answered and all copies agree with the leader.
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const open: string[] = [];
    for (const b of [...BADGES].sort()) if ((await w.once("eu", "swipe", { badge: b })).open) open.push(b);
    for (const r of REGIONS) {
      const a = await w.once(r, "active", {});
      if (JSON.stringify(a.badges) !== JSON.stringify(open)) fail(`seed ${seed} calm ${r} ${a.badges} vs ${open}`);
    }
  });
}
console.log({ swipes, actives, unanswered, failures });
process.exit(failures ? 1 : 0);
