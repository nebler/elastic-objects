import { world } from "@kit/plain";
import { object } from "./object.js";

const R = ["us-east", "eu", "asia"] as const;
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;
let failures = 0;
const check = (ok: boolean, what: string) => { if (!ok) { failures++; if (failures < 10) console.log("FAIL", what); } };

async function run(seed: number, faults: boolean) {
  const w = await world(object, {}, seed);
  const lat: Record<string, number[]> = {};
  const timed = async (region: (typeof R)[number], op: string, args: any, read = false) => {
    const t = w.now();
    const a = await w.call(region, op, args, { read });
    (lat[`${op} ${region}`] ??= []).push(w.now() - t);
    return a;
  };
  await w.run(async () => {
    const walkers = ["a", "b", "c", "d", "__proto__", "w:x", ""];
    const best = new Map<string, number>();
    const last: Record<string, number> = {};
    if (faults) w.faults = { lose: 0.15, late: 0.1 };
    let done = false;
    const chaos = (async () => {
      while (faults && !done) {
        await w.sleep(500 + w.rand() * 1500);
        w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    })();
    const callers = Array.from({ length: 12 }, async (_, c) => {
      const region = R[c % 3]!;
      for (let i = 0; i < 30; i++) {
        const walker = walkers[Math.floor(w.rand() * walkers.length)]!;
        const steps = Math.floor(w.rand() * 1000) + i * 100;
        const key = w.newKey();
        try {
          const a = await w.call(region, "report", { walker, steps }, { key });
          check(a.ok === true, "ok");
          best.set(walker, Math.max(best.get(walker) ?? 0, steps));
          if (w.rand() < 0.2) await w.call(region, "report", { walker, steps }, { key, again: true });
          const s = await timed(region, "standing", { walker }, true);
          const k = region + walker;
          check(s.steps >= (last[k] ?? 0), "standing went back");
          last[k] = s.steps;
          if (!faults) check(s.steps >= steps, "read own report");
          await timed(region, "report", { walker, steps: 1 });
          await timed(region, "team", {}, true);
        } catch (e) { if (!faults) throw e; }
        await w.sleep(w.rand() * 300);
      }
    });
    await Promise.all(callers);
    done = true;
    await chaos;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15_000);
    for (const region of R) {
      let sum = 0;
      for (const walker of walkers) {
        const { steps } = await w.call(region, "standing", { walker }, { read: true });
        sum += steps;
        // A report that gave up after 8 tries may or may not have run, so under faults only >=.
        check(faults ? steps >= (best.get(walker) ?? 0) : steps === (best.get(walker) ?? 0), `seed ${seed} ${region} ${walker} ${steps} ${best.get(walker)}`);
      }
      const team = await w.call(region, "team", {}, { read: true });
      check(team.steps === sum, `seed ${seed} team ${team.steps} ${sum}`);
    }
    const all = await Promise.all(R.map(async (r) => JSON.stringify(await Promise.all(walkers.map((walker) => w.call(r, "standing", { walker }, { read: true }))))));
    check(new Set(all).size === 1, `seed ${seed} regions differ`);
  });
  return lat;
}

const calm = await run(1, false);
for (const [k, v] of Object.entries(calm)) console.log(k, median(v).toFixed(1), "ms");
for (let seed = 2; seed < 22; seed++) await run(seed, true);

// Freshness without faults: a report is visible elsewhere within 5 s.
const w = await world(object, {}, 99);
await w.run(async () => {
  await w.call("asia", "report", { walker: "z", steps: 7 });
  await w.sleep(1000);
  for (const r of R) check((await w.call(r, "team", {}, { read: true })).steps === 7, "fresh " + r);
});
console.log(failures ? `${failures} failures` : "all passed");
