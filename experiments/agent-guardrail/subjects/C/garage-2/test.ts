import { world, } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
let bad = 0;
const check = (c: boolean, m: string) => { if (!c) { bad++; console.log("FAIL", m); } };

// calm: latency, capacity usable everywhere, forged and repeated passes
for (const seed of [1, 2, 3]) {
  const w = await world(object, { spaces: 60 }, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: unknown, o = {}) => {
      const t = w.now(); const v = await w.call(r, op, args, o); (lat[`${op} ${r}`] ??= []).push(w.now() - t); return v;
    };
    const passes: string[] = [];
    for (let i = 0; i < 30; i++) {
      const r = REGIONS[i % 3]!;
      const e = await timed(r, "enter", { plate: "a" + i });
      check(e.ok, "turned away with room"); passes.push(e.pass);
      await timed(r, "free", {}, { read: true });
    }
    for (let i = 0; i < 9; i++) {
      const r = REGIONS[(i + 1) % 3]!;
      const two = await Promise.all([timed(r, "leave", { pass: passes[i] }), timed(REGIONS[i % 3]!, "leave", { pass: passes[i] })]);
      check(two.filter((x) => x.ok).length === 1, "double leave");
    }
    check(!(await w.call("eu", "leave", { pass: "p3" })).ok, "forged");
    const e = await w.call("asia", "enter", { plate: "z" });
    check((await w.call("us-east", "leave", { pass: e.pass })).ok, "leave right after enter");
    await w.sleep(15000);
    // fill from one region, then another
    for (const r of REGIONS) {
      let got: string[] = [];
      for (;;) { const x = await w.call(r, "enter", { plate: "f" }); if (!x.ok) break; got.push(x.pass); }
      check(got.length === 39, `${r} could use ${got.length} of 39`);
      for (const p of got) await w.call(r, "leave", { pass: p });
      await w.sleep(15000);
    }
    for (const r of REGIONS) check((await w.call(r, "free", {}, { read: true })).spaces === 39, "free calm");
    console.log("seed", seed, Object.entries(lat).map(([k, v]) => `${k}=${median(v)}`).join(" "));
  });
}

// chaos: loss, lateness, crashes, repeats, double use
for (let seed = 10; seed < 22; seed++) {
  const w = await world(object, { spaces: 8 }, seed);
  await w.run(async () => {
    const inside = new Map<string, boolean>(); // pass -> a leave got ok
    const oks = new Map<string, Set<string>>(); // pass -> keys answered ok
    const answers = new Map<string, string>(); const staying = new Set<string>();
    let maxInside = 0, unknownEnter = 0, unknownLeave = 0, failures = 0;
    const same = (key: string, v: unknown) => { const s = JSON.stringify(v); if (answers.has(key)) check(answers.get(key) === s, "answer changed " + key); answers.set(key, s); };
    w.faults = { lose: 0.05, late: 0.03 };
    const car = async (i: number) => {
      await w.sleep(w.rand() * 30000);
      const r = REGIONS[Math.floor(w.rand() * 3)]!, key = `e${seed}-${i}`;
      let e: any;
      try { e = await w.call(r, "enter", { plate: "c" + i }, { key }); } catch { unknownEnter++; return; }
      same(key, e);
      if (w.rand() < 0.2) try { same(key, await w.call(r, "enter", { plate: "c" + i }, { key, again: true })); } catch { failures++; }
      if (!e.ok) return;
      check(!inside.has(e.pass), "pass twice");
      inside.set(e.pass, false); oks.set(e.pass, new Set());
      staying.add(e.pass); maxInside = Math.max(maxInside, staying.size); check(staying.size <= 8, `over capacity ${staying.size}`);
      await w.sleep(w.rand() * 3000);
      staying.delete(e.pass); // lower bound of cars inside: not yet asked to leave
      const leave = async (lr: Region, lk: string) => {
        try { const v = await w.call(lr, "leave", { pass: e.pass }, { key: lk }); same(lk, v); if (v.ok) { inside.set(e.pass, true); oks.get(e.pass)!.add(lk); } } catch { unknownLeave++; }
      };
      const a = REGIONS[Math.floor(w.rand() * 3)]!, b = REGIONS[Math.floor(w.rand() * 3)]!;
      await Promise.all(w.rand() < 0.4 ? [leave(a, "l1" + key), leave(b, "l2" + key)] : [leave(a, "l1" + key)]);
      check(oks.get(e.pass)!.size <= 1, "pass opened twice");
    };
    const crashes = (async () => { for (let i = 0; i < 6; i++) { await w.sleep(5000); w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1500); } })();
    await Promise.all([...Array.from({ length: 80 }, (_, i) => car(i)), crashes]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20000);
    const free = await Promise.all(REGIONS.map((r) => w.call(r, "free", {}, { read: true })));
    const still = [...inside.values()].filter((x) => !x).length;
    if (!unknownEnter && !unknownLeave) check(free.every((f) => f.spaces === 8 - still), `free ${JSON.stringify(free)} expected ${8 - still}`);
    // drain what we know of, then every space must be usable
    for (const [p, out] of inside) if (!out) check((await w.call("eu", "leave", { pass: p })).ok || unknownLeave > 0, "cannot get out");
    await w.sleep(15000);
    const f = (await w.call("asia", "free", {}, { read: true })).spaces;
    let n = 0; while ((await w.call("asia", "enter", { plate: "q" })).ok) n++;
    check(n === f, `free says ${f}, could enter ${n}`);
    if (!unknownEnter) check(f === 8, `after drain free ${f}`);
    console.log("chaos", seed, { cars: inside.size, maxInside, unknownEnter, unknownLeave, failures, free: f });
  });
}
console.log(bad ? `${bad} FAILURES` : "all passed");
