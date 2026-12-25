import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS, type World } from "@kit/world";
import { object } from "./object.js";

const names = ["ann", "bob", "cat", "dan", "__proto__", "eve"];
const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1]!;

/** Callers that note what was told ok, check that reads are sane, then check the settled answers. */
async function scenario(seed: number, faults: World["faults"], crash: boolean) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const told: Record<string, number> = Object.create(null);
    const tried: Record<string, number> = Object.create(null);
    const acks: { walker: string; steps: number; at: number }[] = [];
    const lat: Record<string, number[]> = {};
    let failed = 0, reads = 0, lostReads = 0;
    const timed = async <T>(n: string, f: () => Promise<T>) => {
      const t = w.now();
      const r = await f();
      (lat[n] ??= []).push(w.now() - t);
      return r;
    };
    w.faults = faults;
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 400; i++) {
      const region = REGIONS[Math.floor(w.rand() * 3)]!;
      const walker = names[Math.floor(w.rand() * names.length)]!;
      const steps = Math.floor(w.rand() * 10000);
      tried[walker] = Math.max(tried[walker] ?? 0, steps);
      const key = w.newKey();
      jobs.push(
        timed(`report ${region}`, () => w.call(region, "report", { walker, steps }, { key })).then(
          async (r) => {
            assert.deepEqual(r, { ok: true });
            told[walker] = Math.max(told[walker] ?? 0, steps);
            acks.push({ walker, steps, at: w.now() });
            if (w.rand() < 0.1) await w.call(region, "report", { walker, steps }, { key, again: true }).catch(() => {});
          },
          () => void failed++,
        ),
      );
      const who = names[Math.floor(w.rand() * names.length)]!;
      const from = REGIONS[Math.floor(w.rand() * 3)]!;
      const start = w.now();
      const must = Math.max(0, ...acks.filter((a) => a.walker === who && a.at <= start - 5000).map((a) => a.steps));
      jobs.push(
        timed(`standing ${from}`, () => w.call(from, "standing", { walker: who }, { read: true })).then(
          (r) => {
            reads++;
            assert.ok(r.steps >= must, `stale: ${r.steps} < ${must}`);
            assert.ok(r.steps <= (tried[who] ?? 0));
          },
          () => void lostReads++,
        ),
      );
      if (i % 10 === 0) jobs.push(timed(`team ${from}`, () => w.call(from, "team", {}, { read: true })).catch(() => void lostReads++));
      if (crash && i % 130 === 60) w.crash(REGIONS[(i / 130) | 0]!, 1500);
      await w.sleep(w.rand() * 60);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const region of REGIONS) {
      let sum = 0;
      for (const walker of names) {
        const { steps } = await w.call(region, "standing", { walker }, { read: true });
        assert.ok(steps >= (told[walker] ?? 0), `lost report of ${walker}`);
        assert.ok(steps <= (tried[walker] ?? 0));
        if (!failed) assert.equal(steps, tried[walker] ?? 0);
        sum += steps;
      }
      assert.deepEqual(await w.call(region, "team", {}, { read: true }), { steps: sum });
    }
    const med = Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, median(v)]));
    if (!faults.lose && !faults.late && !crash) {
      assert.equal(failed + lostReads, 0);
      for (const [k, v] of Object.entries(med)) assert.ok(v <= (k.startsWith("report") ? 50 : 30), `${k} ${v}`);
    }
    console.log(seed, JSON.stringify(faults), crash, { failed, reads, lostReads }, faults.lose || crash ? "" : med);
  });
}

await scenario(1, { lose: 0, late: 0 }, false);
for (const seed of [2, 3, 4]) await scenario(seed, { lose: 0.05, late: 0.03 }, true);
await scenario(5, { lose: 0.2, late: 0.1 }, true);

// Idle object: reads after a long quiet time are still answered quickly.
const w = await world(object, {}, 9);
await w.run(async () => {
  const lat: number[] = [];
  await w.call("asia", "report", { walker: "a", steps: 5 });
  for (let i = 0; i < 40; i++) {
    await w.sleep(3000 + w.rand() * 1000);
    const t = w.now();
    assert.deepEqual(await w.call(REGIONS[i % 3]!, "team", {}, { read: true }), { steps: 5 });
    lat.push(w.now() - t);
  }
  console.log("idle median", median(lat), "max", Math.max(...lat));
});

// A region goes down right after an ok: elsewhere a read more than 5 s later has it, or fails.
for (const wait of [0, 100, 600]) {
  const w = await world(object, {}, 11);
  await w.run(async () => {
    await w.sleep(2000);
    await w.call("asia", "report", { walker: "a", steps: 7 });
    await w.sleep(wait);
    w.crash("asia", 20000);
    await w.sleep(5100);
    const seen = await w.once("eu", "standing", { walker: "a" }).then((r) => String(r.steps), () => "failed");
    assert.ok(seen !== "0", "stale answer");
    await w.sleep(30000);
    assert.deepEqual(await w.call("eu", "team", {}, { read: true }), { steps: 7 });
    console.log("outage", wait, seen);
  });
}
