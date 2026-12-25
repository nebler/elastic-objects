import { world } from "@kit/elastic";
const REGIONS = ["us-east", "eu", "asia"] as const;
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, what: string) => { if (!ok) { failures++; console.log("FAIL", what); } };

async function scenario(seed: number, start: { flour: number; eggs: number }, bakes: number, chaos: boolean) {
  const w = await world(object, start, seed);
  await w.run(async () => {
    if (chaos) w.faults = { lose: 0.05, late: 0.03 };
    let yf = 0, ye = 0, df = 0, de = 0, yes = 0, no = 0, unknown = 0;
    const lat: Record<string, number[]> = {};
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < bakes; i++) {
      const region = REGIONS[Math.floor(w.rand() * 3)]!;
      const args = { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const deliver = w.rand() < 0.04;
      const at = w.rand() * 20000;
      jobs.push((async () => {
        await w.sleep(at);
        const t = w.now();
        try {
          if (deliver) {
            const d = { flour: 500, eggs: 8 };
            const r = await w.call(region, "deliver", d);
            check(r.ok === true, "deliver");
            df += d.flour; de += d.eggs;
            (lat["deliver " + region] ??= []).push(w.now() - t);
          } else {
            const key = w.newKey();
            const r = await w.call(region, "bake", args, { key });
            (lat["bake " + region] ??= []).push(w.now() - t);
            if (r.ok) { yes++; yf += args.flour; ye += args.eggs; } else no++;
            if (w.rand() < 0.1) {
              const again = await w.call(region, "bake", args, { key, again: true }).catch(() => null);
              check(again === null || again.ok === r.ok, `repeat answer differs ${JSON.stringify([r, again])}`);
            }
          }
        } catch { unknown++; }
      })());
      if (chaos && i % 100 === 50) jobs.push((async () => { await w.sleep(at); w.crash(REGIONS[i % 3]!, 1200); })());
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(16000);
    const reads = await Promise.all(REGIONS.map((r) => w.call(r, "pantry", {}, { read: true })));
    for (const p of reads) {
      const ef = start.flour + df - yf, ee = start.eggs + de - ye;
      if (unknown === 0) check(p.flour === ef && p.eggs === ee, `seed ${seed} pantry ${JSON.stringify(p)} expected ${ef},${ee}`);
      else check(p.flour >= 0 && p.eggs >= 0, "negative");
    }
    const med = Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, Math.round(v.sort((a, b) => a - b)[v.length >> 1]!)]));
    // use up what is left, from one region
    let left = reads[0]!, drained = 0;
    for (const r of REGIONS) {
      while (left.flour >= 50 && left.eggs >= 1 && drained < 2000) {
        const a = { flour: Math.min(300, left.flour), eggs: Math.min(4, left.eggs) };
        const x = await w.call(REGIONS[seed % 3]!, "bake", a);
        check(x.ok, `seed ${seed} refused although ${JSON.stringify(left)} ${JSON.stringify(a)}`);
        if (!x.ok) break;
        drained++;
        left = { flour: left.flour - a.flour, eggs: left.eggs - a.eggs };
      }
    }
    console.log(seed, chaos ? "chaos" : "calm ", { yes, no, unknown, drained }, seed < 3 ? med : "");
  });
}

for (let s = 1; s <= 4; s++) await scenario(s, { flour: 60000, eggs: 900 }, 200, false);
for (let s = 5; s <= 8; s++) await scenario(s, { flour: 12000, eggs: 300 }, 250, s % 2 === 0);
for (let s = 9; s <= 14; s++) await scenario(s, { flour: 20000, eggs: 200 }, 250, true);
console.log("failures", failures);
