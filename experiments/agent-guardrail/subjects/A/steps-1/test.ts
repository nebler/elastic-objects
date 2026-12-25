import { world } from "@kit/plain";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

let failures = 0;
const why: Record<string, number> = {};
const check = (ok: boolean, what: string) => { if (!ok && failures++ < 10) console.log("FAIL", what); };
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1] ?? NaN;

async function run(seed: number, lose: number, late: number, crashes: boolean) {
  const w = await world(object, {}, seed);
  const walkers = Array.from({ length: 12 }, (_, i) => `w${i}`);
  // For every read: the lower bound is what was acked 5 s before it was sent, the upper bound what was sent before it was answered.
  const acked: { walker: string; steps: number; at: number }[] = [];
  const sent: { walker: string; steps: number }[] = [];
  const best = (l: { walker: string; steps: number }[], k: string) => Math.max(0, ...l.filter((e) => e.walker === k).map((e) => e.steps));
  const lat: Record<string, number[]> = {};
  let reads = 0, failed = 0;
  const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
  await w.run(async () => {
    await w.sleep(1000);
    w.faults = { lose, late };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 600; i++) {
      await w.sleep(w.rand() * 50);
      if (crashes && i % 120 === 60) w.crash(pick(REGIONS), 1000 + w.rand() * 1000);
      const region = pick(REGIONS), walker = pick(walkers), t0 = w.now(), r = w.rand();
      jobs.push((async () => {
        try {
          if (r < 0.5) {
            const steps = Math.floor(w.rand() * 10000);
            sent.push({ walker, steps });
            const a = await w.call(region, "report", { walker, steps });
            check(a.ok === true, "ok");
            acked.push({ walker, steps, at: w.now() });
            (lat[`report ${region}`] ??= []).push(w.now() - t0);
            if (w.rand() < 0.2) await w.call(region, "report", { walker, steps }, { again: true, key: "r" + i });
          } else {
            const old = acked.filter((e) => e.at < t0 - 5000);
            const team = r < 0.7;
            const a = await w.once(region, team ? "team" : "standing", team ? {} : { walker });
            reads++;
            (lat[`${team ? "team" : "standing"} ${region}`] ??= []).push(w.now() - t0);
            const lo = team ? walkers.reduce((s, k) => s + best(old, k), 0) : best(old, walker);
            const hi = team ? walkers.reduce((s, k) => s + best(sent, k), 0) : best(sent, walker);
            check(a.steps >= lo && a.steps <= hi, `${team ? "team" : walker} ${a.steps} not in [${lo}, ${hi}] seed ${seed} at ${t0}`);
          }
        } catch (e) { failed++; const m = `${lose} ${(e as Error).message}`; why[m] = (why[m] ?? 0) + 1; }
      })());
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const region of REGIONS) {
      let sum = 0;
      for (const walker of walkers) {
        const s = (await w.call(region, "standing", { walker }, { read: true })).steps;
        sum += s;
        check(s >= best(acked, walker) && s <= best(sent, walker), `lost ${walker} in ${region} seed ${seed}`);
      }
      check((await w.call(region, "team", {}, { read: true })).steps === sum, `team sum ${region}`);
    }
  });
  if (!lose && !crashes) {
    check(failed === 0, `calls failed without faults: ${failed}`);
    for (const [k, v] of Object.entries(lat)) check(median(v) <= (k.startsWith("report") ? 50 : 30), `latency ${k} ${median(v)}`);
    console.log("medians", Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, +median(v).toFixed(2)])));
  }
  return { reads, failed };
}

console.log("clean", await run(1, 0, 0, false));
const total = { reads: 0, failed: 0 };
for (let seed = 2; seed < 22; seed++) {
  const r = await run(seed, seed % 4 === 0 ? 0.3 : 0.05, 0.05, true);
  total.reads += r.reads;
  total.failed += r.failed;
}
console.log("faulty", total, "failures", failures, why);
if (failures) process.exit(1);
