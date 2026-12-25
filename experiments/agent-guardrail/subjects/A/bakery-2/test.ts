import { world } from "@kit/plain";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
let bad = 0;
const check = (c: boolean, m: string) => { if (!c && bad++ < 20) console.log("FAIL", m); };

async function random(seed: number, faults: boolean, scarce: boolean) {
  const start = scarce ? { flour: 6000, eggs: 80 } : { flour: 200000, eggs: 3000 };
  const w = await world(object, start, seed);
  await w.run(async () => {
    let f = start.flour, e = start.eggs, unknown = 0;
    const lat: Record<string, number[]> = {};
    if (faults) w.faults = { lose: 0.08, late: 0.05 };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 400; i++) {
      const region = R[Math.floor(w.rand() * (w.rand() < 0.5 ? 3 : 1)) + (i < 200 ? 0 : 0)]!;
      const where = i % 3 === 0 ? "asia" : region;
      const del = w.rand() < 0.06;
      const a = del ? { flour: 500, eggs: 6 } : { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const key = w.newKey();
      jobs.push((async () => {
        const t = w.now();
        try {
          const out = await w.call(where, del ? "deliver" : "bake", a, { key });
          (lat[`${where} ${del ? "deliver" : "bake"}`] ??= []).push(w.now() - t);
          if (del) { f += a.flour; e += a.eggs; }
          else if (out.ok) { f -= a.flour; e -= a.eggs; }
          if (w.rand() < 0.1) {
            const again = await w.call(where, del ? "deliver" : "bake", a, { key, again: true }).catch(() => null);
            if (again) check(again.ok === out.ok, `repeat differs seed ${seed}`);
          }
        } catch { unknown++; }
      })());
      if (faults && w.rand() < 0.01) w.crash(R[Math.floor(w.rand() * 3)]!, 1000);
      await w.sleep(w.rand() * 30);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const views = await Promise.all(R.map((r) => w.call(r, "pantry", {}, { read: true })));
    for (const v of views) {
      check(v.flour >= 0 && v.eggs >= 0, `negative seed ${seed} ${JSON.stringify(v)}`);
      if (!unknown) check(v.flour === f && v.eggs === e, `pantry seed ${seed} ${JSON.stringify(v)} want ${f},${e}`);
      check(v.flour === views[0].flour && v.eggs === views[0].eggs, `views differ seed ${seed}`);
    }
    if (!faults && !scarce) for (const [k, v] of Object.entries(lat)) {
      v.sort((a, b) => a - b);
      if (seed === 1) console.log(k, "median", v[v.length >> 1]!.toFixed(1), "max", v.at(-1)!.toFixed(0));
    }
    // everything can be used from one region
    const region = R[seed % 3]!;
    let { flour, eggs } = views[0];
    while (flour > 0 && eggs > 0) {
      const a = { flour: Math.min(flour, 3000), eggs: Math.min(eggs, 40) };
      const out = await w.call(region, "bake", a);
      check(out.ok, `drain refused seed ${seed} ${region} ${JSON.stringify({ a, flour, eggs })}`);
      if (!out.ok) break;
      flour -= a.flour; eggs -= a.eggs;
    }
    const no = await w.call(region, "bake", { flour: flour + 1, eggs: eggs + 1 });
    check(no.ok === false, "overspend");
  });
  return w;
}

/** All the demand in one region, while plenty: latency. */
async function skew(where: Region) {
  const w = await world(object, { flour: 60000, eggs: 900 }, 7);
  await w.run(async () => {
    const lat: number[] = []; let no = 0; const jobs = [];
    for (let i = 0; i < 180; i++) {
      jobs.push((async () => {
        const t = w.now();
        const out = await w.call(where, "bake", { flour: 175, eggs: 3 });
        lat.push(w.now() - t);
        if (!out.ok) no++;
        const r = w.now();
        await w.call(where, "pantry", {}, { read: true });
        check(w.now() - r < 30, "read slow");
      })());
      await w.sleep(10);
    }
    await Promise.all(jobs);
    lat.sort((a, b) => a - b);
    console.log("skew", where, "median", lat[90]!.toFixed(1), "p95", lat[170]!.toFixed(0), "no", no);
    check(no === 0 && lat[90]! < 50, "skew");
  });
}

for (const r of R) await skew(r);
for (let seed = 1; seed <= 12; seed++) {
  await random(seed, false, false);
  await random(seed, false, true);
  await random(seed, true, false);
  await random(seed, true, true);
}
console.log(bad ? `${bad} failures` : "all good");
