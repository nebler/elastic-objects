import { world, } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
function check(c: boolean, m: string) { if (!c) { console.log("FAIL", m); process.exitCode = 1; } }

async function calm(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    let fails = 0, total = 0, banked = 0;
    const t = async (r: any, op: string, args: any, read = false) => {
      const a = w.now();
      try { const x = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true }); (lat[`${op} ${r}`] ??= []).push(w.now() - a); return x; }
      catch (e: any) { fails++; if (fails < 4) console.log(op, r, w.now(), e.message); }
    };
    for (let i = 0; i < 150; i++) {
      const r = REGIONS[i % 3]!;
      await Promise.all(REGIONS.map(async (g) => { const c = 1 + Math.floor(w.rand() * 500); if (await t(g, "tip", { cents: c })) total += c; }));
      await t(r, "jar", {}, true);
      if (i % 17 === 0) banked += (await t(r, "payout", {}))?.cents ?? 0;
      if (i % 40 === 39) await w.sleep(20000); // idle
      if (i % 40 === 39) for (const g of REGIONS) await t(g, "jar", {}, true);
    }
    await w.sleep(15000);
    const jar = (await t("eu", "jar", {}, true)).cents;
    check(jar + banked === total, `calm sum ${jar}+${banked} != ${total}`);
    check(fails === 0, `calm fails ${fails}`);
    for (const [k, v] of Object.entries(lat)) console.log(k, median(v), Math.max(...v));
  });
}

async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const tips: { c: number; ok: boolean; at: number }[] = [];
    const pays: Promise<void>[] = [], reads: number[] = [];
    let banked = 0, unknownPay = 0, wrong = 0;
    const paidSeen = new Map<string, number>();
    w.faults = { lose: 0.08, late: 0.05 };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 200; i++) {
      const r = REGIONS[Math.floor(w.rand() * 3)]!;
      const c = 1 + Math.floor(w.rand() * 500);
      const rec = { c, ok: false, at: 0 };
      tips.push(rec);
      const key = w.newKey();
      jobs.push(w.call(r, "tip", { cents: c }, { key }).then(async () => {
        rec.ok = true; rec.at = w.now();
        if (w.rand() < 0.1) await w.call(r, "tip", { cents: c }, { key, again: true }).catch(() => {});
      }, () => {}));
      if (i % 11 === 0) {
        const pkey = w.newKey();
        const once = async () => {
          const before = tips.filter((t) => t.ok && t.at < w.now() - 0).reduce((a, t) => a + t.c, 0);
          try {
            const x = await w.call(r, "payout", {}, { key: pkey });
            const old = paidSeen.get(pkey);
            if (old === undefined) { paidSeen.set(pkey, x.cents); banked += x.cents; } else if (old !== x.cents) wrong++;
          } catch { unknownPay++; }
          void before;
        };
        pays.push(once(), w.sleep(50).then(once));
      }
      if (i % 13 === 0) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 150);
    }
    await Promise.all([...jobs, ...pays]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20000);
    const jar = (await w.call("us-east", "jar", {}, { read: true })).cents;
    const last = (await w.call("asia", "payout", {})).cents;
    const okSum = tips.filter((t) => t.ok).reduce((a, t) => a + t.c, 0);
    const allSum = tips.reduce((a, t) => a + t.c, 0);
    const total = banked + jar;
    check(wrong === 0, "payout answers differ");
    check(jar === last, `jar ${jar} last ${last}`);
    // payouts whose answer never came are counted nowhere here
    if (unknownPay === 0) check(total >= okSum && total <= allSum, `seed ${seed}: ${total} not in ${okSum}..${allSum}`);
    else check(total <= allSum, `seed ${seed}: ${total} > ${allSum}`);
    console.log("chaos", seed, { ok: tips.filter((t) => t.ok).length, banked, jar, okSum, allSum, unknownPay });
  });
}

for (const s of [1, 2]) await calm(s);
for (let s = 1; s <= 8; s++) await chaos(s);

async function bounds(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const tips: { c: number; sent: number; ok: number }[] = [];
    const pays: { start: number; end: number; cents: number }[] = [];
    const reads: { start: number; end: number; cents: number }[] = [];
    let failedReads = 0, stop = false;
    w.faults = { lose: seed % 2 ? 0.2 : 0.05, late: 0.1 };
    const jobs: Promise<unknown>[] = [];
    const reader = (async () => {
      while (!stop) {
        for (const r of REGIONS) {
          const start = w.now();
          try { const x = await w.once(r, "jar", {}); reads.push({ start, end: w.now(), cents: x.cents }); } catch { failedReads++; }
        }
        await w.sleep(100);
      }
    })();
    for (let i = 0; i < 300; i++) {
      const r = REGIONS[Math.floor(w.rand() * 3)]!;
      const rec = { c: 1 + Math.floor(w.rand() * 500), sent: w.now(), ok: Infinity };
      tips.push(rec);
      jobs.push(w.call(r, "tip", { cents: rec.c }).then(() => { rec.ok = w.now(); }, () => {}));
      if (i % 9 === 0) {
        const p = { start: w.now(), end: Infinity, cents: -1 };
        pays.push(p);
        jobs.push(w.call(r, "payout", {}).then((x) => { p.cents = x.cents; p.end = w.now(); }, () => {}));
      }
      if (i % 37 === 0) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 2000);
      await w.sleep(w.rand() * 200);
    }
    await Promise.all(jobs);
    stop = true;
    await reader;
    const sum = <T>(a: T[], f: (t: T) => number) => a.reduce((n, t) => n + f(t), 0);
    const lostPays = pays.filter((p) => p.cents < 0).length;
    let bad = 0;
    for (const p of pays) if (p.cents >= 0 && !lostPays) {
      const have = sum(pays.filter((q) => q.start <= p.end), (q) => q.cents);
      if (have < sum(tips.filter((t) => t.ok < p.start - 5000), (t) => t.c)) bad++;
    }
    for (const x of reads) if (!lostPays) {
      const lo = sum(tips.filter((t) => t.ok < x.start - 5000), (t) => t.c) - sum(pays.filter((q) => q.start <= x.end), (q) => q.cents);
      const hi = sum(tips.filter((t) => t.sent <= x.end), (t) => t.c) - sum(pays.filter((q) => q.end < x.start - 5000), (q) => q.cents);
      if (x.cents < lo || x.cents > hi) bad++;
    }
    check(bad === 0, `bounds ${seed}: ${bad}`);
    console.log("bounds", seed, { reads: reads.length, failedReads, lostPays, bad, pays: pays.length });
  });
}
for (let s = 11; s <= 18; s++) await bounds(s);
