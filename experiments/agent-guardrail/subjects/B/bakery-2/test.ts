import { world } from "@kit/elastic";
import { REGIONS, type World } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1] ?? 0;
let failures = 0;
const check = (c: boolean, msg: string) => { if (!c) { failures++; console.log("FAIL", msg); } };
const int = (w: World, lo: number, hi: number) => lo + Math.floor(w.rand() * (hi - lo + 1));

async function latency(seed: number) {
  const w = await world(object, { flour: 60000, eggs: 900 }, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: any, op: string, args: unknown, read = false) => {
      const t = w.now();
      const x = await w.call(r, op, args, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return x;
    };
    for (let i = 0; i < 30; i++) {
      await Promise.all(REGIONS.map(async (r) => {
        const b = await timed(r, "bake", { flour: int(w, 50, 300), eggs: int(w, 1, 4) });
        check(b.ok, "refused while plenty");
        await timed(r, "pantry", {}, true);
      }));
      if (i % 5 === 0) for (const r of REGIONS) await timed(r, "deliver", { flour: 100, eggs: 2 });
      await w.sleep(100);
    }
    console.log(Object.entries(lat).map(([k, v]) => `${k}: ${median(v).toFixed(0)}`).join(" | "));
  });
}

async function chaos(seed: number, faults: boolean) {
  const start = { flour: 6000, eggs: 80 };
  const w = await world(object, start, seed);
  await w.run(async () => {
    const promised = { flour: 0, eggs: 0 };
    const delivered = { flour: 0, eggs: 0 };
    let unknown = 0;
    if (faults) w.faults = { lose: 0.05, late: 0.03 };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 150; i++) {
      const r = REGIONS[int(w, 0, 2)]!;
      const isDel = w.rand() < 0.07;
      const args = isDel ? { flour: int(w, 0, 900), eggs: int(w, 0, 12) } : { flour: int(w, 50, 300), eggs: int(w, 1, 4) };
      const op = isDel ? "deliver" : "bake";
      const key = w.newKey();
      jobs.push((async () => {
        try {
          const x = await w.call(r, op, args, { key });
          if (isDel) { delivered.flour += args.flour; delivered.eggs += args.eggs; }
          else if (x.ok) { promised.flour += args.flour; promised.eggs += args.eggs; }
          if (w.rand() < 0.15) {
            try {
              const y = await w.call(r, op, args, { key, again: true });
              check(y.ok === x.ok, `repeat differs ${JSON.stringify([x, y])}`);
            } catch {}
          }
        } catch { unknown++; }
      })());
      if (faults && w.rand() < 0.02) w.crash(REGIONS[int(w, 0, 2)]!, int(w, 800, 2000));
      await w.sleep(int(w, 0, 80));
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20000);
    const left = { flour: start.flour + delivered.flour - promised.flour, eggs: start.eggs + delivered.eggs - promised.eggs };
    const seen = await Promise.all(REGIONS.map((r) => w.call(r, "pantry", {}, { read: true })));
    if (!unknown) for (const s of seen) check(s.flour === left.flour && s.eggs === left.eggs, `seed ${seed} pantry ${JSON.stringify(s)} != ${JSON.stringify(left)}`);
    else console.log("seed", seed, "unanswered", unknown, JSON.stringify(seen[0]), JSON.stringify(left));
    // drain everything from one region
    const r = REGIONS[seed % 3]!;
    const s = seen[0];
    let f = s.flour, e = s.eggs;
    while (f > 0 && e > 0) {
      const n = { flour: Math.min(300, f), eggs: Math.min(4, e) };
      const x = await w.call(r, "bake", n);
      check(x.ok, `seed ${seed} cannot drain ${r}: ${JSON.stringify(n)} of ${f},${e}`);
      if (!x.ok) break;
      f -= n.flour; e -= n.eggs;
    }
    check(!(await w.call(r, "bake", { flour: f + 1, eggs: e + 1 })).ok, "overdraw");
    await w.sleep(10000);
    for (const q of REGIONS) {
      const p = await w.call(q, "pantry", {}, { read: true });
      if (!unknown) check(p.flour === f && p.eggs === e, `seed ${seed} end ${JSON.stringify(p)} != ${f},${e}`);
    }
  });
}

const t0 = Date.now();
await latency(1);
for (let seed = 1; seed <= 6; seed++) await chaos(seed, false);
console.log("calm done", (Date.now() - t0) / 1000);
for (let seed = 1; seed <= 40 && Date.now() - t0 < 45000; seed++) { await chaos(seed, true); if (seed % 10 === 0) console.log("chaos", seed); }
console.log("failures", failures, (Date.now() - t0) / 1000);
