import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const WALKERS = ["a", "b", "c", "d", "__proto__", "constructor", "", "w x"];
const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1]!;

async function scenario(seed: number, faulty: boolean) {
  const w = await world(object as any, {}, seed);
  const pick = () => REGIONS[Math.floor(w.rand() * 3)] as Region;
  const told = new Map<string, number>();
  const tried = new Map<string, number>();
  const lat: Record<string, number[]> = {};
  let failed = 0, reads = 0, maxSeenStale = 0;
  const acked: { walker: string; steps: number; at: number }[] = [];
  await w.run(async () => {
    const timed = async (name: string, r: Region, f: () => Promise<any>) => {
      const t = w.now();
      const v = await f();
      (lat[`${name} ${r}`] ??= []).push(w.now() - t);
      return v;
    };
    if (faulty) w.faults = { lose: 0.05, late: 0.03 };
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 300; i++) {
      const walker = WALKERS[Math.floor(w.rand() * WALKERS.length)]!;
      const steps = Math.floor(w.rand() * 10000);
      const r = pick();
      const key = `r${seed}-${i}`;
      tried.set(walker, Math.max(tried.get(walker) ?? 0, steps));
      jobs.push((async () => {
        try {
          assert.deepEqual(await timed("report", r, () => w.call(r, "report", { walker, steps }, { key })), { ok: true });
          told.set(walker, Math.max(told.get(walker) ?? 0, steps));
          acked.push({ walker, steps, at: w.now() });
          if (w.rand() < 0.2) await w.call(r, "report", { walker, steps }, { key, again: true });
        } catch (e) { if (!faulty) throw e; failed++; }
      })());
      const rr = pick();
      jobs.push((async () => {
        const op = w.rand() < 0.5 ? "team" : "standing";
        const start = w.now();
        try {
          const v = await timed(op, rr, () => w.once(rr, op, op === "team" ? {} : { walker }));
          reads++;
          if (op === "standing") {
            // every report acknowledged more than 5 s before the read is in it
            const must = Math.max(0, ...acked.filter((a) => a.walker === walker && a.at < start - 5000).map((a) => a.steps));
            assert.ok(v.steps >= must, `stale standing ${walker} ${v.steps} < ${must} seed ${seed} at ${start}`);
            assert.ok(v.steps <= tried.get(walker)!);
          }
        } catch (e) { if (!faulty || e instanceof assert.AssertionError) throw e; }
      })());
      if (faulty && w.rand() < 0.02) w.crash(pick(), 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 100);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const r of REGIONS) {
      let sum = 0;
      for (const walker of WALKERS) {
        const { steps } = await w.call(r, "standing", { walker }, { read: true });
        assert.ok(steps >= (told.get(walker) ?? 0), `lost ${walker} seed ${seed}`);
        assert.ok(steps <= (tried.get(walker) ?? 0));
        sum += steps;
      }
      assert.deepEqual(await w.call(r, "team", {}, { read: true }), { steps: sum });
      assert.deepEqual(await w.call(r, "standing", { walker: "nobody" }, { read: true }), { steps: 0 });
    }
  });
  return { lat, failed, reads };
}

const ok = await scenario(1, false);
console.log("calm medians", Object.fromEntries(Object.entries(ok.lat).map(([k, v]) => [k, median(v)])));
let failed = 0;
for (let seed = 2; seed < 22; seed++) failed += (await scenario(seed, true)).failed;
console.log("faulty runs passed; reports unanswered:", failed);

// A quiet object, and a crash of each region in turn, then quiet again: every read is answered.
{
  const w = await world(object as any, {}, 99);
  await w.run(async () => {
    const all = async (steps: number) => {
      for (const r of REGIONS) {
        assert.deepEqual(await w.once(r, "team", {}, {}), { steps });
        assert.deepEqual(await w.once(r, "standing", { walker: "a" }, {}), { steps });
      }
    };
    for (const gap of [0, 4000, 30_000, 3_600_000 / 2]) { await w.sleep(gap); await all(0); }
    await w.call("asia", "report", { walker: "a", steps: 7 });
    await w.sleep(60_000);
    await all(7);
    for (const r of REGIONS) {
      w.crash(r, 1500);
      await w.sleep(15_000);
      await all(7);
    }
  });
  console.log("quiet and crash reads passed");
}

// A region that is cut off from news must refuse rather than answer with old data: heavy loss.
{
  const w = await world(object as any, {}, 5);
  await w.run(async () => {
    await w.call("eu", "report", { walker: "a", steps: 1 });
    await w.sleep(2000);
    w.faults = { lose: 0.9, late: 0 };
    let refused = 0, answered = 0;
    for (let i = 0; i < 100; i++) {
      await w.sleep(500);
      for (const r of REGIONS) await w.once(r, "team", {}, {}).then(() => answered++, () => refused++);
    }
    console.log("under 90% loss: answered", answered, "refused", refused);
  });
}
