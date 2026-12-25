import { world } from "@kit/elastic";
const REGIONS = ["us-east", "eu", "asia"] as const;
import { object } from "./object.js";

const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
const SEEDS = Number(process.env.SEEDS ?? 12);
const FROM = Number(process.env.FROM ?? 1);
let bad = 0;

async function scenario(seed: number, faults: boolean, crashes: boolean) {
  const w = await world(object, {}, seed);
  const lat: Record<string, number[]> = {};
  let ok = 0, maybe = 0, paidOut = 0, readFail = 0, payFail = 0, fail = 0;
  const problems: string[] = [];
  const answers = new Map<string, number>();
  const acked: { t: number; c: number }[] = [];
  const pays: { start: number; end: number; c: number }[] = [];
  const timed = async <T>(op: string, region: string, f: () => Promise<T>) => {
    const t = w.now();
    const r = await f();
    (lat[`${op} ${region}`] ??= []).push(w.now() - t);
    return r;
  };
  await w.run(async () => {
    if (faults) w.faults = { lose: 0.05, late: 0.03 };
    const jobs: Promise<void>[] = [];
    let sent = 0;
    for (let i = 0; i < 300; i++) {
      const region = REGIONS[Math.floor(w.rand() * 3)]!;
      const x = w.rand();
      await w.sleep(w.rand() * Number(process.env.GAP ?? 40));
      if (crashes && i % 70 === 35) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      if (i === 150 && seed % 3 === 0) await w.sleep(12000); // quiet spell
      if (x < 0.75) {
        const cents = 1 + Math.floor(w.rand() * 500);
        const key = w.newKey();
        sent += cents;
        jobs.push((async () => {
          try {
            await timed("tip", region, () => w.call(region, "tip", { cents }, { key }));
            ok += cents;
            acked.push({ t: w.now(), c: cents });
            if (w.rand() < 0.1) await w.call(region, "tip", { cents }, { key, again: true }).catch(() => {});
          } catch { maybe += cents; fail++; }
        })());
      } else if (x < 0.85) {
        const key = w.newKey();
        const one = async (again: boolean) => {
          const p = { start: w.now(), end: Infinity, c: -1 };
          if (!again) pays.push(p);
          try {
            const r = await timed("payout", region, () => w.call(region, "payout", {}, { key, again }));
            const old = answers.get(key);
            if (!again) { p.end = w.now(); p.c = r.cents; }
            if (old === undefined) { answers.set(key, r.cents); paidOut += r.cents; }
            else if (old !== r.cents) problems.push(`payout answers differ ${old} ${r.cents}`);
            if (r.cents < 0) problems.push("negative payout");
            if (paidOut > sent) problems.push("paid more than sent");
          } catch { payFail++; }
        };
        jobs.push((async () => { await one(false); if (w.rand() < 0.3) await one(true); })());
      } else {
        jobs.push((async () => {
          try {
            const r = await timed("jar", region, () => w.call(region, "jar", {}, { read: true }));
            if (r.cents < 0 || r.cents > sent) problems.push(`jar ${r.cents}`);
            const now = w.now();
            // at least: tips acknowledged 6 s ago, less every payout begun so far
            const old = acked.filter((a) => a.t < now - 6000).reduce((n, a) => n + a.c, 0);
            const unknown = pays.some((p) => p.c < 0);
            const gone = pays.reduce((n, p) => n + Math.max(0, p.c), 0);
            if (!unknown && r.cents < old - gone) problems.push(`jar ${r.cents} < ${old - gone}`);
          } catch { readFail++; }
        })());
      }
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(16000);
    const jars = [];
    for (const r of REGIONS) jars.push((await w.call(r, "jar", {}, { read: true })).cents);
    const last = (await w.call("eu", "payout", {})).cents;
    // a payout whose answer never arrived cannot be seen by this test, so count it only when all were answered
    const total = paidOut + last;
    if (payFail === 0) {
      if (total < ok || total > ok + maybe) problems.push(`total ${total} ok ${ok} maybe ${maybe}`);
      for (const j of jars) if (j !== last) problems.push(`jar ${j} != ${last}`);
    } else if (total > ok + maybe) problems.push(`overpaid`);
  });
  if (problems.length) { bad++; console.log("seed", seed, faults, crashes, problems.slice(0, 5)); }
  return { lat, fail, payFail, readFail };
}

for (const [faults, crashes] of [[false, false], [true, false], [true, true]] as const) {
  const all: Record<string, number[]> = {};
  let fail = 0, payFail = 0, readFail = 0;
  for (let s = FROM; s < FROM + SEEDS; s++) {
    const r = await scenario(s, faults, crashes);
    for (const [k, v] of Object.entries(r.lat)) (all[k] ??= []).push(...v);
    fail += r.fail; payFail += r.payFail; readFail += r.readFail;
  }
  console.log({ faults, crashes, unanswered: { tip: fail, payout: payFail, jar: readFail } });
  if (!faults) console.log(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, `med ${med(v).toFixed(0)} max ${Math.max(...v).toFixed(0)}`])));
}

// sparse traffic: one call every few seconds, nothing wrong
{
  const w = await world(object, {}, 99);
  await w.run(async () => {
    for (const gap of [0, 3000, 8000, 30000, 120000]) {
      for (const r of REGIONS) {
        await w.sleep(gap);
        for (const [op, args, o] of [["jar", {}, { read: true }], ["tip", { cents: 5 }, {}], ["jar", {}, { read: true }], ["payout", {}, {}]] as const) {
          const t = w.now();
          try { const a = await w.call(r, op, args, o); console.log(gap, r, op, Math.round(w.now() - t), JSON.stringify(a)); }
          catch (e) { console.log(gap, r, op, "FAIL", String(e)); bad++; }
        }
      }
    }
  });
}
console.log(bad ? `${bad} BAD` : "all good");
