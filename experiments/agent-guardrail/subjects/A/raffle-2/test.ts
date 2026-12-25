import assert from "node:assert/strict";
import { world } from "@kit/plain";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// Nothing wrong: latency and basic answers.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    for (const r of R) {
      const lat: Record<string, number[]> = { enter: [], status: [] };
      for (let i = 0; i < 20; i++) {
        let t = w.now();
        assert.deepEqual(await w.call(r, "enter", { person: `${r}-${i % 15}` }), { ok: true });
        lat.enter!.push(w.now() - t);
        t = w.now();
        assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: false, winner: null });
        lat.status!.push(w.now() - t);
      }
      console.log(r, "enter", median(lat.enter!), "status", median(lat.status!));
    }
    const t = w.now();
    const [a, b] = await Promise.all([w.call("asia", "draw", {}), w.call("eu", "draw", {})]);
    console.log("draw", w.now() - t);
    assert.deepEqual(a, b);
    assert.equal(a.entrants.length, 45);
    assert.ok(a.entrants.includes(a.winner));
    for (const r of R) {
      assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: a.winner });
      assert.deepEqual(await w.call(r, "enter", { person: "late" }), { ok: false });
      assert.deepEqual(await w.call(r, "draw", {}), a);
    }
  });
}

// Faults, crashes, repeats.
let draws = 0;
for (let seed = 1; seed <= 400; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.15, late: 0.1 };
    let pressed = Infinity;
    let drawnAt = Infinity;
    let done = false;
    const must = new Set<string>();
    const all = new Set<string>();
    const answers: any[] = [];
    const tryIt = async (f: () => Promise<void>) => { try { await f(); } catch (e) { if (e instanceof assert.AssertionError) throw e; } };

    const enter = (i: number) => tryIt(async () => {
      await w.sleep(w.rand() * 4000);
      const r = R[i % 3]!, person = `p${i % 25}`, key = w.newKey();
      all.add(person);
      const a = await w.call(r, "enter", { person }, { key });
      if (a.ok && w.now() < pressed) must.add(person);
      await w.sleep(w.rand() * 3000);
      assert.deepEqual(await w.call(r, "enter", { person }, { key, again: true }), a, `repeat, seed ${seed}`);
    });
    const draw = () => tryIt(async () => {
      await w.sleep(1000 + w.rand() * 5000);
      pressed = Math.min(pressed, w.now());
      const a = await w.call(R[Math.floor(w.rand() * 3)]!, "draw", {});
      drawnAt = Math.min(drawnAt, w.now());
      answers.push(a);
    });
    const status = () => tryIt(async () => {
      await w.sleep(w.rand() * 15000);
      const t = w.now();
      const s = await w.call(R[Math.floor(w.rand() * 3)]!, "status", {}, { read: true });
      if (t > drawnAt + 5000) assert.equal(s.drawn, true, `stale status, seed ${seed}`);
      if (s.drawn) answers.push({ winner: s.winner });
    });
    const after = (i: number) => tryIt(async () => {
      await w.sleep(w.rand() * 15000);
      const t = w.now();
      const a = await w.call(R[i % 3]!, "enter", { person: `z${i}` });
      all.add(`z${i}`);
      if (t > drawnAt) assert.equal(a.ok, false, `entry after draw, seed ${seed}`);
    });
    const crashes = async () => {
      while (!done) {
        await w.sleep(w.rand() * 4000);
        if (!done) w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    };
    void crashes();
    for (let i = 40; i < 50; i++) all.add(`z${i}`);
    for (let i = 0; i < 10; i++) all.add(`z${i}`);
    await Promise.all([
      ...Array.from({ length: 40 }, (_, i) => enter(i)),
      draw(), draw(), draw(),
      ...Array.from({ length: 20 }, (_, i) => status()),
      ...Array.from({ length: 10 }, (_, i) => after(i)),
    ]);
    done = true;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = await w.call("eu", "draw", {});
    for (const r of R) {
      assert.deepEqual(await w.call(r, "draw", {}), final);
      assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: final.winner });
    }
    for (const a of answers) {
      assert.equal(a.winner, final.winner, `seed ${seed}`);
      if (a.entrants) assert.deepEqual(a.entrants, final.entrants, `seed ${seed}`);
    }
    if (answers.length) draws++;
    assert.ok(final.entrants.includes(final.winner));
    assert.equal(new Set(final.entrants).size, final.entrants.length);
    for (const p of must) assert.ok(final.entrants.includes(p), `missing ${p}, seed ${seed}`);
    for (const p of final.entrants) assert.ok(all.has(p), `stranger ${p}, seed ${seed}`);
  });
}
console.log("ok; seeds with a draw under faults:", draws);
