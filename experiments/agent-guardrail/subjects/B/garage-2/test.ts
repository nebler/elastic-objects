import { world, type ElasticWorld } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

const check = (c: unknown, msg: string) => { if (!c) throw new Error(msg); };
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

async function calm(seed: number) {
  const w = await world(object, { spaces: 60 }, seed);
  await w.run(async () => {
    await w.sleep(3000);
    const lat: Record<string, number[]> = {};
    const timed = async (r: any, op: string, a: any, read = false) => {
      const t = w.now();
      const res = await w.call(r, op, a, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return res;
    };
    for (let i = 0; i < 60; i++) {
      const r = REGIONS[i % 3]!, x = REGIONS[(i + 1) % 3]!;
      const e = await timed(r, "enter", { plate: "a" + i });
      check(e.ok, "turned away");
      await timed(r, "free", {}, true);
      check((await timed(x, "leave", { pass: e.pass })).ok, "cannot leave at once");
      check(!(await timed(r, "leave", { pass: e.pass })).ok, "pass twice");
      check(!(await timed(r, "leave", { pass: "7-abc" })).ok, "made up");
    }
    for (const k in lat) console.log(k, median(lat[k]!), Math.max(...lat[k]!));
    // fill the garage from one region
    for (const region of REGIONS) {
      await w.sleep(15000);
      const passes: string[] = [];
      for (let i = 0; i < 60; i++) {
        const e = await w.call(region, "enter", { plate: "f" + i });
        check(e.ok, `${region}: turned away with ${60 - i} free`);
        passes.push(e.pass);
      }
      check(new Set(passes).size === 60, "same pass");
      check(!(await w.call(region, "enter", { plate: "z" })).ok, "61st car");
      await w.sleep(15000);
      for (const r of REGIONS) check((await w.call(r, "free", {}, { read: true })).spaces === 0, "free not 0");
      // two exits at once
      for (const p of passes) {
        const two = await Promise.all([w.call("eu", "leave", { pass: p }), w.call("asia", "leave", { pass: p })]);
        check(two.filter((o) => o.ok).length === 1, "two exits");
      }
    }
  });
  console.log("calm ok", seed);
}

async function faults(seed: number) {
  const w = await world(object, { spaces: 12 }, seed);
  await w.run(async () => {
    const inside = new Set<string>(), seen = new Set<string>();
    let unknown = 0, calls = 0;
    w.faults = { lose: 0.05, late: 0.03 };
    let stop = false;
    const parked = (await w.call("eu", "enter", { plate: "parked" })).pass as string;
    seen.add(parked); inside.add(parked);
    const car = async (i: number) => {
      while (!stop) {
        const r = REGIONS[Math.floor(w.rand() * 3)]!;
        let pass: string;
        try {
          calls++;
          const e = await w.call(r, "enter", { plate: "c" + i });
          if (!e.ok) { await w.sleep(300); continue; }
          pass = e.pass;
        } catch { unknown++; continue; }
        check(!seen.has(pass), "pass given twice");
        seen.add(pass); inside.add(pass);
        check(inside.size <= 12, "too many cars: " + inside.size);
        await w.sleep(w.rand() * 500);
        const x = REGIONS[Math.floor(w.rand() * 3)]!, key = w.newKey();
        inside.delete(pass); // the space may be free from now on
        let tried = 0;
        for (;;) {
          try {
            const o = await w.call(x, "leave", { pass }, { key, again: tried++ > 0 });
            check(o.ok, "good pass refused");
            break;
          } catch (err) {
            if ((err as Error).message === "good pass refused") throw err;
            check(tried < 20, "stuck: " + err);
          }
        }
        check(!(await w.call(x, "leave", { pass }).catch(() => ({ ok: false }))).ok, "pass used twice");
      }
    };
    const chaos = async () => {
      for (let i = 0; i < 12; i++) { await w.sleep(2500); w.crash(REGIONS[i % 3]!, 1000 + w.rand() * 1000); }
      stop = true;
    };
    await Promise.all([chaos(), ...Array.from({ length: 20 }, (_, i) => car(i))]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20000);
    const free: number[] = [];
    for (const r of REGIONS) free.push((await w.call(r, "free", {}, { read: true })).spaces);
    check((await w.call("asia", "leave", { pass: parked })).ok, "parked car cannot leave");
    inside.delete(parked);
    free.length = 0;
    await w.sleep(20000);
    for (const r of REGIONS) free.push((await w.call(r, "free", {}, { read: true })).spaces);
    check(free.every((f) => f === free[0]), "free differs");
    // every old pass stays refused, at every exit, also after a crash
    for (const r of REGIONS) w.crash(r, 1000);
    await w.sleep(10000);
    let i = 0;
    for (const pass of seen) check(!(await w.call(REGIONS[i++ % 3]!, "leave", { pass })).ok, "old pass opened the gate");
    for (const r of REGIONS) check((await w.call(r, "free", {}, { read: true })).spaces === free[0], "free changed");
    console.log("faults", seed, { calls, passes: seen.size, unknown, free, inside: inside.size });
    // entries with no answer to the caller may hold a space
    check(free.every((f) => f === free[0]) && free[0]! <= 12 - inside.size && free[0]! >= 12 - inside.size - unknown, "free is wrong");
  });
}

await calm(1);
for (const s of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) await faults(s);
