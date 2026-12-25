import { world } from "@kit/elastic";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
const fails: string[] = [];
const check = (c: boolean, m: string) => { if (!c) fails.push(m); };
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// latency while plenty
{
  const w = await world(object, { flour: 60000, eggs: 900 }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const t = async (r: Region, op: string, a: unknown, read = false) => {
      const t0 = w.now();
      const x = await w.call(r, op, a, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t0);
      return x;
    };
    for (let i = 0; i < 30; i++)
      await Promise.all(R.flatMap((r) => [t(r, "bake", { flour: 100, eggs: 2 }), t(r, "pantry", {}, true), ...(i % 10 ? [] : [t(r, "deliver", { flour: 500, eggs: 5 })])]));
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", median(v), "max", Math.max(...v));
  });
}

// random runs, with and without faults
let unanswered = 0;
for (let seed = 1; seed <= 40; seed++) {
  const faulty = seed > 10;
  const start = { flour: 3000 + (seed % 5) * 1000, eggs: 30 + (seed % 7) * 10 };
  const w = await world(object, start, seed);
  await w.run(async () => {
    const have = { ...start };
    let unknown = 0;
    if (faulty) w.faults = { lose: 0.05, late: 0.03 };
    const ps: Promise<void>[] = [];
    for (let i = 0; i < 80; i++) {
      const r = R[Math.floor(w.rand() * 3)]!;
      const del = w.rand() < 0.08;
      const a = del ? { flour: 500, eggs: 6 } : { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const op = del ? "deliver" : "bake";
      const key = w.newKey();
      ps.push((async () => {
        await w.sleep(w.rand() * 6000);
        try {
          const x = await w.call(r, op, a, { key });
          if (del) { have.flour += a.flour; have.eggs += a.eggs; }
          else if (x.ok) { have.flour -= a.flour; have.eggs -= a.eggs; }
          if (w.rand() < 0.1) {
            const y = await w.call(r, op, a, { key, again: true }).catch(() => null);
            check(!y || y.ok === x.ok, `seed ${seed}: repeat differs`);
          }
        } catch (e) { unknown++; if (!faulty) fails.push(`seed ${seed}: calm ${op} failed ${e}`); }
      })());
    }
    if (faulty && seed % 2) ps.push((async () => { await w.sleep(2000); w.crash(R[seed % 3]!, 1500); })());
    await Promise.all(ps);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    unanswered += unknown;
    const views = await Promise.all(R.map((r) => w.call(r, "pantry", {}, { read: true })));
    for (const v of views) {
      check(v.flour >= 0 && v.eggs >= 0, `seed ${seed}: negative`);
      if (!unknown) check(v.flour === have.flour && v.eggs === have.eggs, `seed ${seed}: pantry ${JSON.stringify(v)} want ${JSON.stringify(have)}`);
      check(JSON.stringify(v) === JSON.stringify(views[0]), `seed ${seed}: views differ`);
    }
    // everything left can be used up from one region
    const region = R[seed % 3]!;
    let { flour, eggs } = views[0];
    const n = Math.min(eggs, Math.floor(flour / 50));
    for (let i = 0; i < n; i++) {
      const x = await w.call(region, "bake", { flour: 50, eggs: 1 });
      check(x.ok, `seed ${seed}: refused with ${flour} ${eggs} left in ${region}`);
      if (!x.ok) break;
      flour -= 50; eggs -= 1;
    }
    check(!(await w.call(region, "bake", { flour: flour + 1, eggs: 1 })).ok, `seed ${seed}: oversold`);
  });
}
console.log("unanswered", unanswered);
console.log(fails.length ? fails.slice(0, 20).join("\n") : "ALL OK", fails.length);

// a bake refused for one ingredient sets nothing aside of the other, and drained pantries refill
for (let seed = 1; seed <= 10; seed++) {
  const w = await world(object, { flour: 900, eggs: 3 }, seed);
  const bad: string[] = [];
  await w.run(async () => {
    const no = await Promise.all(R.flatMap((r) => [1, 2, 3].map(() => w.call(r, "bake", { flour: 300, eggs: 4 }))));
    if (no.some((x) => x.ok)) bad.push("oversold");
    await w.sleep(1500);
    const yes = await w.call(R[seed % 3]!, "bake", { flour: 900, eggs: 3 });
    if (!yes.ok) bad.push("refused after refusals");
    await w.call("eu", "deliver", { flour: 300, eggs: 2 });
    await w.sleep(200); // a copy may say "none" for a moment after it was last told so
    const again = await w.call(R[seed % 3]!, "bake", { flour: 300, eggs: 2 });
    if (!again.ok) bad.push("refused right after delivery");
  });
  if (bad.length) console.log("seed", seed, bad);
}
console.log("refusal and refill runs done");
