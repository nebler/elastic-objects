import assert from "node:assert/strict";
import { world } from "@kit/plain";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const regions: Region[] = ["us-east", "eu", "asia"];
const signs = ["KX7QT", "__proto__", "W1AW"];
const people = ["ann", "bob", "cy"];

async function calm(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    // At once, before any copy has synced.
    assert.deepEqual(await w.once("asia", "lookup", { sign: "A" }), { person: null });
    for (const r of regions) {
      const sign = `S-${r}`;
      let t = w.now();
      assert.deepEqual(await w.once(r, "claim", { sign, person: "p" }, { key: `c-${r}`, first: true }), { ok: true });
      assert.ok(w.now() - t < 1000);
      assert.deepEqual(await w.call(r, "claim", { sign, person: "p" }), { ok: true });
      assert.deepEqual(await w.call(r, "claim", { sign, person: "q" }), { ok: false });
      assert.deepEqual(await w.call(r, "release", { sign, person: "q" }), { ok: false });
      await w.sleep(2000);
      for (const at of regions) {
        t = w.now();
        assert.deepEqual(await w.once(at, "lookup", { sign }), { person: "p" });
        assert.ok(w.now() - t < 30);
      }
      assert.deepEqual(await w.call(r, "release", { sign, person: "p" }), { ok: true });
      // A repeat of the old claim gets the old answer and takes nothing.
      assert.deepEqual(await w.call(r, "claim", { sign, person: "p" }, { key: `c-${r}`, again: true }), { ok: true });
      await w.sleep(2000);
      for (const at of regions) assert.deepEqual(await w.once(at, "lookup", { sign }), { person: null });
    }
  });
}

/**
 * Many callers, loss, lateness and crashes. Each person calls one at a time on a
 * sign, so whether that person holds it follows from their own answers.
 */
async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  const stats = { answered: 0, failed: 0, reads: 0, refused: 0 };
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.06 };
    /** When the truth about a sign was one value: for reads. */
    const history = new Map<string, { at: number; person: string | null }[]>();
    const held = new Map<string, string>(); // sign -> person who was told ok and has not asked to release
    const repeats: (() => Promise<void>)[] = [];
    let done = false;

    const actor = async (person: string, sign: string) => {
      for (let i = 0; i < 25; i++) {
        const region = regions[Math.floor(w.rand() * 3)]!;
        const op = w.rand() < 0.55 ? "claim" : "release";
        const key = w.newKey();
        const mine = held.get(sign) === person;
        if (op === "release" && mine) held.delete(sign);
        let out: { ok: boolean };
        try {
          out = await w.call(region, op, { sign, person }, { key });
        } catch {
          stats.failed++;
          return; // state unknown: this person stops
        }
        stats.answered++;
        if (op === "claim") {
          if (out.ok) {
            const other = held.get(sign);
            assert.ok(other === undefined || other === person, `two holders of ${sign}: ${other} ${person} seed ${seed}`);
            held.set(sign, person);
          } else {
            assert.ok(!mine, `claim lost, seed ${seed}`);
            stats.refused++;
          }
        } else assert.equal(out.ok, mine, `release, seed ${seed}`);
        if (w.rand() < 0.3) {
          repeats.push(async () => {
            const again = await w.call(region, op, { sign, person }, { key, again: true }).catch(() => out);
            assert.deepEqual(again, out, `repeat differs, seed ${seed}`);
          });
          await repeats[Math.floor(w.rand() * repeats.length)]!();
        }
        await w.sleep(w.rand() * 500);
      }
    };
    const reader = async () => {
      while (!done) {
        const sign = signs[Math.floor(w.rand() * 3)]!;
        const r = await w.call(regions[Math.floor(w.rand() * 3)]!, "lookup", { sign }, { read: true }).catch(() => null);
        if (r) {
          stats.reads++;
          assert.ok(r.person === null || people.includes(r.person));
        }
        await w.sleep(100);
      }
    };
    const crasher = async () => {
      while (!done) {
        await w.sleep(1000 + w.rand() * 4000);
        w.crash(w.rand() < 0.5 ? "us-east" : regions[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    };
    const others = [reader(), crasher()];
    await Promise.all(signs.flatMap((s) => people.map((p) => actor(p, s))));
    done = true;
    await Promise.all(others);
    for (const r of repeats) await r();

    // Calm: all regions agree, and every free sign can be claimed.
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const sign of signs) {
      const seen = [];
      for (const r of regions) seen.push((await w.once(r, "lookup", { sign })).person);
      assert.equal(new Set(seen).size, 1, `regions differ on ${sign}: ${seen} seed ${seed}`);
      if (held.has(sign)) assert.equal(seen[0], held.get(sign), `claim lost on ${sign}, seed ${seed}`);
      if (seen[0] !== null) assert.deepEqual(await w.call("eu", "release", { sign, person: seen[0] }), { ok: true });
      assert.deepEqual(await w.call("asia", "claim", { sign, person: "new" }), { ok: true });
    }
  });
  return stats;
}

/** A sign changes all the time; no lookup may be more than 5 s behind. */
async function staleness(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.12, late: 0.1 };
    const answered: number[] = []; // answered[i]: when claim of person i came back
    let done = false;
    let worst = 0;
    const writer = async () => {
      for (let i = 0; i < 60; i++) {
        await w.call("us-east", "claim", { sign: "X", person: `${i}` }).catch(() => { done = true; throw new Error("writer gave up"); });
        answered[i] = w.now();
        await w.sleep(700);
        await w.call("us-east", "release", { sign: "X", person: `${i}` });
        if (i % 9 === 8) w.crash("us-east", 1500);
      }
      done = true;
    };
    const reader = async (r: Region) => {
      while (!done) {
        const t = w.now();
        const got = await w.once(r, "lookup", { sign: "X" }).catch(() => null);
        if (got && got.person !== null) {
          // Claims answered more than 5 s ago by a later person make this answer too old.
          const next = answered[Number(got.person) + 1];
          if (next !== undefined) worst = Math.max(worst, t - next);
        }
        await w.sleep(100);
      }
    };
    await Promise.all([writer(), ...regions.map(reader)]);
    assert.ok(worst <= 5000, `stale by ${worst} ms, seed ${seed}`);
  });
}

for (let seed = 1; seed <= 5; seed++) await calm(seed);
console.log("calm ok");
const total = { answered: 0, failed: 0, reads: 0, refused: 0 };
for (let seed = 1; seed <= 40; seed++) {
  const s = await chaos(seed);
  for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += s[k];
}
console.log("chaos ok", total);
for (let seed = 1; seed <= 10; seed++) await staleness(seed);
console.log("staleness ok");
