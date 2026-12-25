import { world, } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
let bad = 0;
const check = (c: boolean, m: string) => { if (!c) { bad++; console.log("FAIL", m); } };

async function calm(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: any, op: string, args: any, read = false) => {
      const t = w.now();
      let v: any;
      try { v = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true }); }
      catch (e) { check(false, `${op} ${r} failed: ${e}`); return; }
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return v;
    };
    let tips = 0, paid = 0;
    for (let i = 0; i < 15; i++) {
      await Promise.all(REGIONS.flatMap((r) => [timed(r, "tip", { cents: 7 }), timed(r, "tip", { cents: 3 })]));
      tips += 30;
      for (const r of REGIONS) {
        await timed(r, "jar", {}, true);
        const p = await timed(r, "payout", {});
        paid += p?.cents ?? 0;
      }
      await w.sleep(i % 5 === 4 ? 120_000 : 100);
      for (const r of REGIONS) { const j = await timed(r, "jar", {}, true); check(j !== undefined, "jar after idle"); }
    }
    await w.sleep(15000);
    paid += (await w.call("eu", "payout", {})).cents;
    check(paid === tips, `calm ${paid} ${tips}`);
    if (seed === 1) for (const k in lat) console.log(k, med(lat[k]!));
  });
}

async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    let ok = 0, maybe = 0, paid = 0, unknownPay = 0, failed = 0;
    const payouts = new Map<string, number>();
    w.faults = { lose: 0.08, late: 0.05 };
    const tip = async () => {
      const r = REGIONS[Math.floor(w.rand() * 3)]!;
      const cents = 1 + Math.floor(w.rand() * 500), key = w.newKey();
      try {
        await w.call(r, "tip", { cents }, { key }); ok += cents;
        if (w.rand() < 0.2) await w.call(r, "tip", { cents }, { key, again: true }).catch(() => {});
      } catch { maybe += cents; failed++; }
    };
    const pay = async () => {
      const r = REGIONS[Math.floor(w.rand() * 3)]!, key = w.newKey();
      try {
        const a = await w.call(r, "payout", {}, { key });
        payouts.set(key, a.cents);
        if (w.rand() < 0.4) {
          const b = await w.call(r, "payout", {}, { key, again: true }).catch(() => null);
          if (b) check(b.cents === a.cents, `repeat differs ${a.cents} ${b.cents}`);
        }
      } catch { unknownPay++; }
    };
    const ps: Promise<unknown>[] = [];
    for (let i = 0; i < 150; i++) {
      ps.push(tip());
      if (i % 15 === 7) ps.push(pay(), pay());
      if (i % 50 === 30) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 200);
      if (i % 10 === 0) ps.push(w.call(REGIONS[i % 3]!, "jar", {}, { read: true }).then((j) => check(j.cents >= 0, "neg"), () => {}));
    }
    await Promise.all(ps);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    let total = 0;
    for (const v of payouts.values()) total += v;
    const last = (await w.call("eu", "payout", {})).cents;
    total += last;
    await w.sleep(6000);
    for (const r of REGIONS) { const j = await w.call(r, "jar", {}, { read: true }); check(j.cents === 0, `jar ${j.cents}`); }
    // payouts whose answer never came are the only money that may be missing
    check(total <= ok + maybe, `overpaid ${total} ${ok}+${maybe}`);
    if (!unknownPay) check(total >= ok, `lost ${total} < ${ok}`);
    console.log("seed", seed, { ok, maybe, total, unknownPay, failed });
  });
}

for (let s = 1; s <= 3; s++) await calm(s);
for (let s = 1; s <= 8; s++) await chaos(s);
console.log(bad ? `${bad} FAILURES` : "all ok");
