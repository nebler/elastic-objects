import { world } from "@kit/plain";
import { REGIONS, type Region, type World } from "@kit/world";
import { object } from "./object.js";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(m); };
const median = (x: number[]) => x.sort((a, b) => a - b)[x.length >> 1] ?? 0;
const read = (w: World, r: Region) => w.call(r, "pantry", {}, { read: true });

/** Latency and draining, without faults. */
async function calm() {
  const w = await world(object, { flour: 60000, eggs: 900 }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: any) => {
      const t = w.now();
      const a = await w.call(r, op, args, { read: op === "pantry" });
      (lat[`${r} ${op}`] ??= []).push(w.now() - t);
      return a;
    };
    for (let i = 0; i < 60; i++) for (const r of REGIONS) {
      await timed(r, "bake", { flour: 100, eggs: 2 });
      await timed(r, "pantry", {});
      if (i % 10 === 0) await timed(r, "deliver", { flour: 10, eggs: 1 });
    }
    for (const k in lat) console.log(k, "median", median(lat[k]!).toFixed(1), "max", Math.max(...lat[k]!).toFixed(0));
    for (const region of REGIONS) {
      const p = await read(w, region);
      console.log("left at", region, p);
    }
  });
  for (const region of REGIONS) {
    const w = await world(object, { flour: 3000, eggs: 40 }, 2);
    await w.run(async () => {
      let t = w.now();
      assert((await w.call(region, "bake", { flour: 3000, eggs: 40 })).ok, `all from ${region}`);
      console.log("drain all from", region, (w.now() - t).toFixed(0), "ms");
      assert(!(await w.call(region, "bake", { flour: 1, eggs: 1 })).ok, "empty");
      await w.call("eu", "deliver", { flour: 500, eggs: 5 });
      assert((await w.call("asia", "bake", { flour: 500, eggs: 5 })).ok, "after delivery");
    });
  }
}

/** Many callers, loss, lateness, crashes, repeated keys. */
async function chaos(seed: number) {
  const P = { flour: 6000, eggs: 90 };
  const w = await world(object, P, seed);
  const why: Record<string, number> = {};
  let failed = 0, yes = 0, no = 0, repeats = 0;
  await w.run(async () => {
    const got = new Map<string, { op: string; args: any; region: Region; a?: any }>();
    w.faults = { lose: 0.08, late: 0.05 };
    let running = true;
    const chaosLoop = (async () => {
      while (running) {
        await w.sleep(300 + w.rand() * 1500);
        if (running) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 500 + w.rand() * 1500);
      }
    })();
    const same = (key: string, a: any) => {
      const g = got.get(key)!;
      if (g.a) assert(g.a.ok === a.ok, `seed ${seed}: ${key} changed its answer`);
      g.a = a;
    };
    const one = async () => {
      await w.sleep(w.rand() * 8000);
      const region = REGIONS[Math.floor(w.rand() * 3)]!;
      const op = w.rand() < 0.12 ? "deliver" : "bake";
      const args = { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const key = w.newKey();
      got.set(key, { op, args, region });
      const send = (again: boolean) => w.call(region, op, args, { key, again }).then((a) => same(key, a), (x) => { failed++; const m = String(x); why[m] = (why[m] ?? 0) + 1; });
      const both = [send(false)];
      if (w.rand() < 0.2) both.push(w.sleep(w.rand() * 600).then(() => (repeats++, send(true))));
      await Promise.all(both);
    };
    const reader = (async () => {
      while (running) {
        await w.sleep(100);
        try {
          const p = await w.once(REGIONS[Math.floor(w.rand() * 3)]!, "pantry", {});
          assert(p.flour >= 0 && p.eggs >= 0, `seed ${seed}: negative ${JSON.stringify(p)}`);
        } catch (e) { if (String(e).includes("negative")) throw e; }
      }
    })();
    await Promise.all(Array.from({ length: 150 }, one));
    running = false;
    await chaosLoop;
    await reader;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    // Unanswered calls are asked again until they are settled.
    for (const [key, g] of got) if (!g.a) g.a = await w.call(g.region, g.op, g.args, { key, again: true });
    for (const [key, g] of got) same(key, await w.call(g.region, g.op, g.args, { key, again: true }));
    await w.sleep(15000);
    let f = P.flour, e = P.eggs;
    for (const g of got.values()) {
      if (g.op === "deliver") (f += g.args.flour), (e += g.args.eggs);
      else if (g.a.ok) (f -= g.args.flour), (e -= g.args.eggs), yes++;
      else no++;
    }
    assert(f >= 0 && e >= 0, `seed ${seed}: oversold ${f} ${e}`);
    for (const r of REGIONS) {
      const p = await read(w, r);
      assert(p.flour === f && p.eggs === e, `seed ${seed}: ${r} shows ${JSON.stringify(p)}, not ${f}/${e}`);
    }
    // All that is left can be used up from any one region.
    const r = REGIONS[seed % 3]!;
    if (f > 0 && e > 0) assert((await w.call(r, "bake", { flour: f, eggs: e })).ok, `seed ${seed}: cannot drain ${f}/${e}`);
  });
  return { seed, yes, no, failed, repeats, why };
}

/** No faults: every call is answered, also when scarce, and when all demand is in one region. */
async function rush(seed: number, P: { flour: number; eggs: number }, count: number, only?: Region) {
  const w = await world(object, P, seed);
  await w.run(async () => {
    const lat: number[] = [];
    let yes = 0, errors = 0, f = P.flour, e = P.eggs;
    await Promise.all(Array.from({ length: count }, async () => {
      await w.sleep(w.rand() * 5000);
      const region = only ?? REGIONS[Math.floor(w.rand() * 3)]!;
      const args = { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const key = w.newKey(), t = w.now();
      let a: any;
      try { a = await w.once(region, "bake", args, { key, first: true }); }
      catch { errors++; a = await w.call(region, "bake", args, { key, again: true }); }
      lat.push(w.now() - t);
      if (a.ok) yes++, (f -= args.flour), (e -= args.eggs);
    }));
    assert(f >= 0 && e >= 0, "oversold");
    await w.sleep(10000);
    const p = await read(w, "eu");
    assert(p.flour === f && p.eggs === e, "wrong rest");
    console.log("rush", seed, only ?? "all", { count, yes, errors, median: median(lat).toFixed(0), max: Math.max(...lat).toFixed(0), f, e });
  });
}

await calm();
await rush(1, { flour: 60000, eggs: 900 }, 300, "asia");
await rush(2, { flour: 60000, eggs: 900 }, 300);
await rush(3, { flour: 6000, eggs: 90 }, 300);
await rush(4, { flour: 1000, eggs: 15 }, 100);
await rush(5, { flour: 60000, eggs: 900 }, 1000, "eu");
const from = Number(process.env.FROM ?? 1), n = Number(process.env.SEEDS ?? 5);
for (let s = from; s < from + n; s++) console.log(JSON.stringify(await chaos(s)));
process.exit(0);
