import assert from "node:assert/strict";
import { world, type ElasticWorld } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

// 1. No faults: answers, shapes, latency per region.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: unknown, read = false) => {
      const t = w.now();
      const out = await w.call(r, op, args, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    assert.deepEqual(await timed("eu", "active", {}, true), { badges: [] });
    for (let i = 0; i < 4; i++)
      for (const r of REGIONS) {
        const badge = i % 2 ? "__proto__" : `b-${r}`;
        assert.deepEqual(await timed(r, "grant", { badge }), { ok: true });
        for (const q of REGIONS) assert.deepEqual(await timed(q, "swipe", { badge }, true), { open: true });
        assert.deepEqual(await timed(r, "revoke", { badge }), { ok: true });
        for (const q of REGIONS) assert.deepEqual(await timed(q, "swipe", { badge }, true), { open: false });
        await timed(r, "active", {}, true);
      }
    await w.call("asia", "grant", { badge: "z" });
    await w.sleep(5000);
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "active", {}, { read: true }), { badges: ["z"] });
    for (const [k, v] of Object.entries(lat)) console.log(k, v.sort((a, b) => a - b)[v.length >> 1]);
  });
}

// 2. Faults and crashes: rules 1 and 2, repeats, staleness of active.
let answered = 0, failed = 0;
const FROM = Number(process.env.FROM ?? 1);
for (let seed = FROM; seed < FROM + Number(process.env.SEEDS ?? 3); seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const badges = ["a", "b", "c"];
    // One writer per badge, so what has answered is known.
    const state: Record<string, { open: boolean; busy: boolean; v: number; since: number }> = {};
    const hist: Record<string, { at: number; end: number; open: boolean }[]> = {};
    for (const b of badges) (state[b] = { open: false, busy: false, v: 0, since: 0 }), (hist[b] = []);
    w.faults = { lose: 0.05, late: 0.05 };
    let done = false;
    const writers = badges.map(async (b) => {
      const s = state[b]!;
      for (let i = 0; i < 8; i++) {
        const region = REGIONS[Math.floor(w.rand() * 3)]!;
        const open = w.rand() < 0.5;
        const op = open ? "grant" : "revoke";
        const key = w.newKey();
        s.busy = true;
        s.v++;
        const h = { at: w.now(), end: Infinity, open };
        hist[b]!.push(h);
        try {
          await w.call(region, op, { badge: b }, { key });
        } catch {
          return; // unknown from here on
        }
        h.end = w.now();
        Object.assign(s, { open, busy: false, since: w.now() });
        if (w.rand() < 0.4) await w.call(region, op, { badge: b }, { key, again: true }).catch(() => {});
        await w.sleep(w.rand() * 2000);
      }
    });
    const readers = REGIONS.map(async (r) => {
      while (!done) {
        const b = badges[Math.floor(w.rand() * 3)]!;
        const s = state[b]!;
        const before = { ...s };
        try {
          const out = await w.once(r, "swipe", { badge: b });
          if (!before.busy && s.v === before.v) assert.equal(out.open, before.open, `seed ${seed} swipe ${b} ${r}`);
          answered++;
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          failed++;
        }
        const t = w.now();
        try {
          const out = await w.once(r, "active", {});
          for (const c of badges) {
            // Settled for longer than 5 s: the display must show it.
            const last = hist[c]!.at(-1);
            if (last && last.end < t - 5000 && !state[c]!.busy) assert.equal(out.badges.includes(c), last.open, `seed ${seed} active ${c} ${r} age ${t - last.end}`);
          }
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
        }
        await w.sleep(w.rand() * 300);
      }
    });
    const chaos = (async () => {
      while (!done) {
        await w.sleep(3000 + w.rand() * 5000);
        w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    })();
    await Promise.all(writers);
    done = true;
    await Promise.all([...readers, chaos]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const r of REGIONS) {
      for (const b of badges) {
        const out = await w.once(r, "swipe", { badge: b });
        if (!state[b]!.busy) assert.equal(out.open, state[b]!.open);
      }
      await w.once(r, "active", {});
    }
  });
}
console.log("ok", { answered, failed });

// 3. A long quiet time must not make the first call fail; a crash and recovery neither.
{
  const w = await world(object, {}, 99);
  await w.run(async () => {
    await w.call("eu", "grant", { badge: "a" });
    for (const quiet of [2000, 6000, 30_000, 600_000]) {
      await w.sleep(quiet);
      for (const r of REGIONS) {
        const t = w.now();
        assert.deepEqual(await w.once(r, "active", {}), { badges: ["a"] }, `active after ${quiet} in ${r}`);
        if (w.now() - t > 30) console.log("slow active", quiet, r, w.now() - t);
        assert.deepEqual(await w.once(r, "swipe", { badge: "a" }), { open: true });
      }
    }
    for (const r of REGIONS) {
      w.crash(r, 1500);
      await w.sleep(15_000);
      for (const q of REGIONS) assert.deepEqual(await w.call(q, "active", {}, { read: true }), { badges: ["a"] }, `after crash of ${r} in ${q}`);
    }
  });
  console.log("quiet ok");
}

// 4. Many callers at once, nothing wrong: every call is answered.
{
  const w = await world(object, {}, 7);
  await w.run(async () => {
    for (const n of [50, 200]) {
      const t = w.now();
      await Promise.all(Array.from({ length: n }, async (_, i) => {
        const r = REGIONS[i % 3]!;
        await w.once(r, "grant", { badge: `p${i}` }, { key: w.newKey(), first: true });
        assert.deepEqual(await w.once(r, "swipe", { badge: `p${i}` }), { open: true });
      }));
      console.log("burst", n, "ms", Math.round(w.now() - t));
    }
  });
}
