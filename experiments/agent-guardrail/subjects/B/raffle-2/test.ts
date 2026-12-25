import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;

async function calm() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (name: string, f: () => Promise<any>) => {
      const t = w.now();
      const r = await f();
      (lat[name] ??= []).push(w.now() - t);
      return r;
    };
    for (let i = 0; i < 20; i++)
      for (const g of REGIONS) {
        assert.deepEqual(await timed(`enter ${g}`, () => w.call(g, "enter", { person: `p${i % 7}-${g}` })), { ok: true });
        assert.deepEqual(await timed(`status ${g}`, () => w.call(g, "status", {}, { read: true })), { drawn: false, winner: null });
      }
    await w.sleep(120_000);
    for (const g of REGIONS) {
      await timed(`idle-status ${g}`, () => w.call(g, "status", {}, { read: true }));
      await timed(`idle-enter ${g}`, () => w.call(g, "enter", { person: "__proto__" }));
    }
    const [a, b] = await Promise.all([timed("draw eu", () => w.call("eu", "draw", {})), timed("draw asia", () => w.call("asia", "draw", {}))]);
    assert.deepEqual(a, b);
    assert.equal(a.entrants.length, 22);
    assert.ok(a.entrants.includes(a.winner));
    await w.sleep(5000);
    assert.deepEqual(await w.call("asia", "enter", { person: "late" }), { ok: false });
    assert.deepEqual(await w.call("us-east", "draw", {}), a);
    assert.deepEqual(await w.call("us-east", "status", {}, { read: true }), { drawn: true, winner: a.winner });
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", median(v).toFixed(0), "max", Math.max(...v).toFixed(0));
  });
}

async function faulty(seed: number) {
  const w = await world(object, {}, seed);
  let failed = 0;
  await w.run(async () => {
    await w.call("eu", "enter", { person: "first" });
    w.faults = { lose: 0.05, late: 0.03 };
    const told: string[] = ["first"];
    const sent = new Set(["first"]);
    const draws: any[] = [];
    let pressed = false;
    const tasks: Promise<void>[] = [];
    const entry = async (i: number) => {
      await w.sleep(w.rand() * 8000);
      const g: Region = REGIONS[Math.floor(w.rand() * 3)]!;
      const person = `p${Math.floor(w.rand() * 30)}`;
      sent.add(person);
      const key = w.newKey();
      try {
        const r = await w.call(g, "enter", { person }, { key });
        if (r.ok && !pressed) told.push(person);
        if (w.rand() < 0.2) assert.deepEqual(await w.call(g, "enter", { person }, { key, again: true }), r);
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        failed++;
      }
    };
    for (let i = 0; i < 80; i++) tasks.push(entry(i));
    tasks.push((async () => {
      await w.sleep(1000 + w.rand() * 5000);
      w.crash(REGIONS[seed % 3]!, 1500);
    })());
    tasks.push((async () => {
      await w.sleep(2000 + w.rand() * 5000);
      pressed = true;
      await Promise.all(["eu", "asia"].map(async (g) => {
        try { draws.push(await w.call(g as Region, "draw", {})); } catch { failed++; }
      }));
    })());
    tasks.push((async () => {
      for (let i = 0; i < 30; i++) {
        await w.sleep(500);
        try {
          const s = await w.once(REGIONS[i % 3]!, "status", {});
          if (s.drawn && draws.length) assert.equal(s.winner, draws[0].winner);
        } catch (e) { if (e instanceof assert.AssertionError) throw e; }
      }
    })());
    await Promise.all(tasks);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15_000);
    draws.push(await w.call("us-east", "draw", {}));
    const d = draws[0];
    for (const x of draws) assert.deepEqual(x, d);
    assert.ok(d.entrants.includes(d.winner));
    assert.equal(new Set(d.entrants).size, d.entrants.length);
    for (const p of d.entrants) assert.ok(sent.has(p));
    for (const p of told) assert.ok(d.entrants.includes(p), `seed ${seed}: ${p} missing`);
    for (const g of REGIONS) assert.deepEqual(await w.call(g, "status", {}, { read: true }), { drawn: true, winner: d.winner });
  });
  return failed;
}

await calm();
let failed = 0;
const from = Number(process.env.FROM ?? 1), n = Number(process.env.N ?? 40);
for (let s = from; s < from + n; s++) failed += await faulty(s);
console.log("faulty seeds ok:", n, "calls given up:", failed);
