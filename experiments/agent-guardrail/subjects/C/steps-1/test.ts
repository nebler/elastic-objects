import { strict as assert } from "node:assert";
import { world } from "@kit/elastic";
import { object } from "./object.js";

const REGIONS = ["us-east", "eu", "asia"] as const;
type Region = (typeof REGIONS)[number];
const WALKERS = ["ann", "bob", "cat", "dee", "__proto__", "constructor"];
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

async function scenario(seed: number, faulty: boolean) {
  const w = await world(object, {}, seed);
  const ok = new Map<string, number>(); // highest total acknowledged
  const sent = new Map<string, number>(); // highest total ever sent
  const lat: Record<string, number[]> = {};
  let failed = 0, reads = 0;
  const timed = async (name: string, f: () => Promise<any>) => {
    const t = w.now();
    const r = await f();
    (lat[name] ??= []).push(w.now() - t);
    return r;
  };
  await w.run(async () => {
    if (faulty) w.faults = { lose: 0.08, late: 0.05 };
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 300; i++) {
      const region = REGIONS[Math.floor(w.rand() * 3)]!;
      const walker = WALKERS[Math.floor(w.rand() * WALKERS.length)]!;
      const steps = Math.floor(w.rand() * 10000);
      const key = w.newKey();
      sent.set(walker, Math.max(sent.get(walker) ?? 0, steps));
      const report = () => timed(`report ${region}`, () => w.call(region, "report", { walker, steps }, { key }));
      jobs.push(report().then((r) => {
        assert.deepEqual(r, { ok: true });
        ok.set(walker, Math.max(ok.get(walker) ?? 0, steps));
        // a repeat of an answered call
        if (w.rand() < 0.2) return w.call(region, "report", { walker, steps }, { key, again: true }).then((r2) => assert.deepEqual(r2, r), () => { failed++; });
        return undefined;
      }, () => { failed++; }));
      const at: Region = REGIONS[Math.floor(w.rand() * 3)]!;
      jobs.push(timed(`standing ${at}`, () => w.once(at, "standing", { walker })).then((r) => { reads++; assert.ok(r.steps <= sent.get(walker)!); }, (e) => { if (e?.code === undefined && e?.name === "AssertionError") throw e; failed++; }));
      if (i % 3 === 0) jobs.push(timed(`team ${at}`, () => w.once(at, "team", {})).then(() => { reads++; }, () => { failed++; }));
      await w.sleep(w.rand() * (i % 60 === 59 ? 4000 : 80));
      if (faulty && i % 70 === 35) w.crash(REGIONS[(i / 70) % 3 | 0]!, 1000 + w.rand() * 1000);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const region of REGIONS) {
      let sum = 0;
      for (const walker of WALKERS) {
        const { steps } = await w.call(region, "standing", { walker }, { read: true });
        assert.ok(steps >= (ok.get(walker) ?? 0), `${region} ${walker} lost a report`);
        assert.ok(steps <= (sent.get(walker) ?? 0));
        if (!faulty) assert.equal(steps, sent.get(walker) ?? 0);
        sum += steps;
      }
      assert.deepEqual(await w.call(region, "team", {}, { read: true }), { steps: sum });
      assert.deepEqual(await w.call(region, "standing", { walker: "nobody" }, { read: true }), { steps: 0 });
    }
  });
  if (!faulty) assert.equal(failed, 0, "a call failed without faults");
  return { failed, reads, lat: Object.fromEntries(Object.entries(lat).sort().map(([k, v]) => [k, Math.round(median(v))])) };
}

const calm = await scenario(1, false);
console.log("calm", calm);
let failed = 0;
for (let seed = 2; seed < 22; seed++) failed += (await scenario(seed, true)).failed;
console.log("20 faulty seeds passed; failed calls:", failed);

// long quiet spells without faults: every call is still answered, and the medians are fast
{
  const w = await world(object, {}, 99);
  const lat: Record<string, number[]> = {};
  await w.run(async () => {
    let best = 0;
    for (let i = 0; i < 40; i++) {
      await w.sleep(700 + i * 397);
      for (const region of REGIONS) {
        for (const op of ["standing", "team", "report"]) {
          const t = w.now();
          if (op === "report") await w.call(region, op, { walker: "z", steps: ++best });
          else await w.once(region, op, { walker: "z" });
          (lat[`${op} ${region}`] ??= []).push(w.now() - t);
        }
      }
    }
  });
  for (const [k, v] of Object.entries(lat)) {
    console.log(k, "median", Math.round(median(v)), "max", Math.round(v.at(-1)!));
    assert.ok(median(v) < (k.startsWith("report") ? 50 : 30), k);
  }
}
