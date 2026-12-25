import { world } from "@kit/plain";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const check = (c: unknown, m: string) => { if (!c) throw new Error(m); };
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

async function latency() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: any, read = false) => {
      const t = w.now(); const v = await w.call(r, op, args, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t); return v;
    };
    await Promise.all(Array.from({ length: 150 }, (_, i) => timed(REGIONS[i % 3]!, "enter", { person: `p${i % 100}` })));
    for (const r of REGIONS) check(!(await timed(r, "status", {}, true)).drawn, "early");
    const d = await Promise.all(REGIONS.map((r) => timed(r, "draw", {})));
    check(new Set(d.map((x) => JSON.stringify(x))).size === 1, "differs");
    check(d[0].entrants.length === 100, "entrants");
    for (const r of REGIONS) {
      check((await timed(r, "status", {}, true)).winner === d[0].winner, "status");
      check((await timed(r, "enter", { person: "late" })).ok === false, "late");
    }
    for (const [k, v] of Object.entries(lat)) console.log(k, median(v).toFixed(1));
  });
}

async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.02 + (seed % 5) * 0.04, late: 0.05 };
    let pressed: number | undefined, answeredDraw = false;
    const must = new Set<string>(), tried = new Set<string>(), draws: any[] = [];
    const jobs: Promise<unknown>[] = [];
    const pick = () => REGIONS[Math.floor(w.rand() * 3)]!;
    const enter = async (i: number) => {
      await w.sleep(w.rand() * 3000);
      const r = pick(), key = `e${seed}-${i}`, person = `p${Math.floor(w.rand() * 30)}`;
      const late = answeredDraw;
      tried.add(person);
      try {
        const a = await w.call(r, "enter", { person }, { key });
        if (a.ok && pressed === undefined) must.add(person);
        check(!(late && a.ok), "ok after draw");
        const b = await w.call(r, "enter", { person }, { key, again: true }).catch(() => a);
        check(a.ok === b.ok, "repeat differs");
      } catch (e: any) { if (!/no answer|crashed/.test(e.message)) throw e; }
    };
    const draw = async () => {
      await w.sleep(500 + w.rand() * 2500);
      while (must.size === 0) await w.sleep(100);
      pressed ??= w.now();
      try { draws.push(await w.call(pick(), "draw", {})); answeredDraw = true; }
      catch (e: any) { if (!/no answer|crashed/.test(e.message)) throw e; }
    };
    const status = async () => {
      await w.sleep(w.rand() * 6000);
      const known = draws[0];
      try {
        const s = await w.call(pick(), "status", {}, { read: true });
        if (known) check(s.drawn && s.winner === known.winner, "stale status");
        if (s.drawn) draws.push({ winner: s.winner });
      } catch (e: any) { if (!/no answer|crashed/.test(e.message)) throw e; }
    };
    for (let i = 0; i < 100; i++) jobs.push(enter(i));
    for (let i = 0; i < 4; i++) jobs.push(draw());
    for (let i = 0; i < 30; i++) jobs.push(status());
    jobs.push((async () => { for (let i = 0; i < 3; i++) { await w.sleep(w.rand() * 2000); w.crash(pick(), 1000 + w.rand() * 1000); } })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const d = await w.call(pick(), "draw", {});
    for (const x of draws) {
      check(x.winner === d.winner, "two winners");
      if (x.entrants) check(JSON.stringify(x.entrants) === JSON.stringify(d.entrants), "two lists");
    }
    check(d.entrants.includes(d.winner), "winner not in");
    check(new Set(d.entrants).size === d.entrants.length, "dup");
    for (const p of must) check(d.entrants.includes(p), `lost ${p}`);
    for (const p of d.entrants) check(tried.has(p), "stranger");
  });
}

await latency();
const t = Date.now();
let n = 0;
for (let s = 1; s <= 400 && Date.now() - t < 30000; s++) {
  try { await chaos(s); n++; } catch (e) { console.log("seed", s); throw e; }
}
console.log("chaos seeds passed:", n);
