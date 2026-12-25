import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// Latency and shapes without faults.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (name: string, f: () => Promise<any>) => {
      const t = w.now();
      const r = await f();
      (lat[name] ??= []).push(w.now() - t);
      return r;
    };
    for (let i = 0; i < 30; i++) {
      const r = REGIONS[i % 3]!;
      assert.deepEqual(await timed(`enter ${r}`, () => w.call(r, "enter", { person: `p${i % 25}` })), { ok: true });
      assert.deepEqual(await timed(`status ${r}`, () => w.call(r, "status", {}, { read: true })), { drawn: false, winner: null });
      await w.sleep(20);
    }
    const [a, b] = await Promise.all([timed("draw eu", () => w.call("eu", "draw", {})), timed("draw asia", () => w.call("asia", "draw", {}))]);
    assert.deepEqual(a, b);
    assert.equal(a.entrants.length, 25);
    assert(a.entrants.includes(a.winner));
    await w.sleep(5000);
    for (const r of REGIONS) {
      assert.deepEqual(await w.call(r, "draw", {}), a);
      assert.deepEqual(await w.call(r, "enter", { person: "late" }), { ok: false });
      assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: a.winner });
    }
    console.log(Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, median(v)])));
  });
}

// Loss, late messages, crashes, repeats, two studios.
const SEEDS = Number(process.env.SEEDS ?? 30);
let drawsSeen = 0;
const start = Date.now();
for (let seed = 1; seed <= SEEDS && Date.now() - start < 40_000; seed++) {
  const w = await world(object, {}, seed);
  try {
    await w.run(async () => {
      w.faults = { lose: 0.08, late: 0.05 };
      const entered = new Set<string>();
      const okAt = new Map<string, number>();
      const answers: string[] = [];
      let pressed = Infinity;
      const enter = async (i: number) => {
        await w.sleep(w.rand() * 6000);
        const r = REGIONS[i % 3]!;
        const person = `p${Math.floor(w.rand() * 40)}`;
        const key = w.newKey();
        entered.add(person);
        try {
          const a = await w.call(r, "enter", { person }, { key });
          if (a.ok && !(okAt.get(person)! <= w.now())) okAt.set(person, w.now());
          if (w.rand() < 0.2) assert.deepEqual(await w.call(r, "enter", { person }, { key, again: true }), a);
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
        }
      };
      const draw = async (i: number) => {
        await w.sleep(1000 + w.rand() * 6000);
        pressed = Math.min(pressed, w.now());
        try {
          answers.push(JSON.stringify(await w.call(REGIONS[i % 3]!, "draw", {})));
        } catch {}
      };
      const chaos = async () => {
        for (let i = 0; i < 4; i++) {
          await w.sleep(w.rand() * 2500);
          w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 500 + w.rand() * 1500);
        }
      };
      await w.call("eu", "enter", { person: "first" });
      entered.add("first");
      okAt.set("first", w.now());
      await Promise.all([chaos(), ...Array.from({ length: 60 }, (_, i) => enter(i)), draw(0), draw(1), draw(2)]);
      w.faults = { lose: 0, late: 0 };
      await w.sleep(15000);
      const final = await w.call("asia", "draw", {});
      for (const a of answers) assert.equal(a, JSON.stringify(final));
      drawsSeen += answers.length;
      assert(final.entrants.includes(final.winner));
      assert.equal(new Set(final.entrants).size, final.entrants.length);
      for (const p of final.entrants) assert(entered.has(p), `${p} never entered`);
      for (const [p, t] of okAt) if (t < pressed) assert(final.entrants.includes(p), `${p} told ok at ${t} < ${pressed} but missing`);
      for (const r of REGIONS) assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: final.winner });
    });
  } catch (e) {
    console.log("seed", seed);
    throw e;
  }
  if (seed % 5 === 0 || seed === SEEDS) console.log("fault seeds passed", seed);
}
console.log("draw answers under faults", drawsSeen, "ok");
