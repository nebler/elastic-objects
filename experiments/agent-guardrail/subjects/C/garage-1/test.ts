import assert from "node:assert/strict";
import type { Region } from "@kit/world";
import { world as ew } from "@kit/elastic";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// latency and basics
{
  const w = await ew(object, { spaces: 300 }, 1);
  await w.run(async () => {
    for (const r of R) {
      const lat: Record<string, number[]> = { enter: [], free: [], leave: [] };
      const timed = async (op: string, args: unknown, read = false) => {
        const t = w.now();
        const x = await w.call(r, op, args, { read });
        lat[op]!.push(w.now() - t);
        return x;
      };
      for (let i = 0; i < 15; i++) {
        const e = await timed("enter", { plate: "a" + i });
        assert(e.ok);
        const x = R[(R.indexOf(r) + 1) % 3]!;
        assert.deepEqual(await w.call(x, "leave", { pass: e.pass }), { ok: true });
        assert.deepEqual(await timed("leave", { pass: e.pass }), { ok: false });
        await timed("free", {}, true);
        await w.sleep(300);
      }
      console.log(r, "median ms", Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, median(v)])));
    }
    assert.deepEqual(await w.call("eu", "leave", { pass: "0-made-up" }), { ok: false });
  });
}

// capacity: fill from one region, all spaces usable; double use at once
{
  const w = await ew(object, { spaces: 20 }, 2);
  await w.run(async () => {
    for (const r of R) {
      await w.sleep(3000);
      const got = [];
      for (let i = 0; i < 22; i++) got.push(await w.call(r, "enter", { plate: "p" + i }));
      assert.equal(got.filter((g) => g.ok).length, 20, r);
      const outs = await Promise.all(got.filter((g) => g.ok).flatMap((g) => R.map((x) => w.call(x, "leave", { pass: g.pass }))));
      assert.equal(outs.filter((o) => o.ok).length, 20);
    }
    await w.sleep(5000);
    for (const r of R) assert.deepEqual(await w.call(r, "free", {}, { read: true }), { spaces: 20 });
  });
}

// random runs with loss, late messages and crashes
const SEEDS = Number(process.env.SEEDS ?? 15);
let total = 0, unanswered = 0;
for (let seed = 1; seed <= SEEDS; seed++) {
  const spaces = 3 + (seed % 10);
  const w = await ew(object, { spaces }, seed);
  await w.run(async () => {
    const inside = new Map<string, string>(); // pass -> plate
    const seen = new Set<string>();
    const unknownLeaves = new Set<string>();
    let unknownEnters = 0, n = 0;
    w.faults = { lose: 0.04, late: 0.03 };
    const driver = async (d: number) => {
      for (let i = 0; i < 12; i++) {
        await w.sleep(w.rand() * 500);
        const r = R[Math.floor(w.rand() * 3)]!;
        total++;
        if (inside.size && w.rand() < 0.45) {
          const pass = [...inside.keys()][Math.floor(w.rand() * inside.size)]!;
          inside.delete(pass);
          const key = w.newKey();
          try {
            const [a, b] = await Promise.all([w.call(r, "leave", { pass }, { key }), w.call(R[(d + i) % 3]!, "leave", { pass })]);
            assert(a.ok !== b.ok, `seed ${seed}: double leave ${a.ok} ${b.ok}`);
            assert.deepEqual(await w.call(r, "leave", { pass }, { key, again: true }), a);
          } catch (e) {
            if (e instanceof assert.AssertionError) throw e;
            unanswered++;
            unknownLeaves.add(pass);
          }
        } else {
          try {
            const x = await w.call(r, "enter", { plate: `${d}-${n++}` });
            if (x.ok) {
              assert(!seen.has(x.pass), `seed ${seed}: pass twice`);
              seen.add(x.pass);
              inside.set(x.pass, "");
              assert(inside.size <= spaces, `seed ${seed}: too many`);
            }
          } catch (e) {
            if (e instanceof assert.AssertionError) throw e;
            unanswered++;
            unknownEnters++;
          }
        }
      }
    };
    const crasher = async () => {
      for (let i = 0; i < 3; i++) {
        await w.sleep(1500 + w.rand() * 2000);
        w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    };
    await Promise.all([crasher(), ...Array.from({ length: 8 }, (_, d) => driver(d))]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const pass of unknownLeaves) await w.call("eu", "leave", { pass });
    await w.sleep(5000);
    for (const r of R) {
      const f = (await w.call(r, "free", {}, { read: true })).spaces;
      const hi = spaces - inside.size;
      assert(f <= hi && f >= hi - unknownEnters, `seed ${seed} ${r}: free ${f}, expected ${hi} (-${unknownEnters})`);
    }
    for (const pass of inside.keys()) assert.deepEqual(await w.call("asia", "leave", { pass }), { ok: true }, `seed ${seed}: stuck`);
    await w.sleep(3000);
    // every space that is left can be used from one region
    const f = (await w.call("eu", "free", {}, { read: true })).spaces;
    for (let i = 0; i < f; i++) assert((await w.call("eu", "enter", { plate: "z" + i })).ok, `seed ${seed}: turned away`);
    assert.deepEqual(await w.call("us-east", "enter", { plate: "over" }), { ok: false });
  });
}
console.log("random ok", SEEDS, "seeds;", total, "steps,", unanswered, "unanswered");

// 60 spaces, half empty on average, cars at every region at once: is `enter` still fast?
{
  const w = await ew(object, { spaces: 60 }, 7);
  await w.run(async () => {
    const lat: Record<string, number[]> = { "us-east": [], eu: [], asia: [] };
    let refused = 0;
    await Promise.all(R.map(async (r) => {
      const mine: string[] = [];
      for (let i = 0; i < 80; i++) {
        const t = w.now();
        const x = await w.call(r, "enter", { plate: r + i });
        lat[r]!.push(w.now() - t);
        if (x.ok) mine.push(x.pass); else refused++;
        if (mine.length > 8) await w.call(r, "leave", { pass: mine.shift() });
        await w.sleep(w.rand() * 300);
      }
    }));
    console.log("60 spaces, enter median ms", Object.fromEntries(R.map((r) => [r, median(lat[r]!)])), "refused", refused);
    assert.equal(refused, 0);
  });
}
