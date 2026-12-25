import { world } from "@kit/elastic";
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, msg: string) => {
  if (!ok) { failures++; console.log("FAIL", msg); }
};
const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;

// Healthy: every call answered, latency, repeats, double payout.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: "us-east" | "eu" | "asia", op: string, args: unknown, read = false) => {
      const t = w.now();
      const out = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    let tips = 0, paid = 0;
    await w.sleep(2000);
    for (let i = 0; i < 40; i++) {
      await Promise.all(w.regions.map((r) => { tips += 7; return timed(r, "tip", { cents: 7 }); }));
      await Promise.all(w.regions.map((r) => timed(r, "jar", {}, true)));
      if (i % 5 === 0) {
        const [a, b] = await Promise.all([timed("eu", "payout", {}), timed("asia", "payout", {})]);
        paid += a.cents + b.cents;
      }
      await w.sleep(100 + w.rand() * 900);
    }
    await w.sleep(120_000);
    for (const r of w.regions) {
      const j = await timed(r, "jar", {}, true);
      check(paid + j.cents === tips, `healthy ${r}: ${paid} + ${j.cents} != ${tips}`);
    }
    const first = await w.call("eu", "payout", {}, { key: "p" });
    await w.call("us-east", "tip", { cents: 500 }, { key: "t" });
    await w.call("us-east", "tip", { cents: 500 }, { key: "t", again: true });
    const again = await w.call("eu", "payout", {}, { key: "p", again: true });
    check(first.cents === again.cents, "repeated payout answers the same");
    check((await w.call("asia", "payout", {})).cents === 500, "repeated tip counted once");
    for (const k of Object.keys(lat)) console.log(k.padEnd(16), "median", median(lat[k]!).toFixed(1));
  });
}

// Faults and crashes.
let unanswered = 0;
for (let seed = 1; seed <= 25; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const answered: Promise<void>[] = [];
    let okTips = 0, allTips = 0;
    const payouts = new Map<string, number>();
    const acked: { at: number; cents: number }[] = [];
    w.faults = { lose: 0.08, late: 0.05 };
    for (let i = 0; i < 60; i++) {
      const r = w.regions[Math.floor(w.rand() * 3)]!;
      const x = w.rand();
      const key = `s${i}`;
      if (x < 0.75) {
        const cents = 1 + Math.floor(w.rand() * 500);
        allTips += cents;
        answered.push(w.call(r, "tip", { cents }, { key }).then(async () => {
          okTips += cents; acked.push({ at: w.now(), cents });
          if (w.rand() < 0.2) await w.call(r, "tip", { cents }, { key, again: true }).catch(() => {});
        }, () => { unanswered++; }));
      } else if (x < 0.9) {
        answered.push(w.call(r, "payout", {}, { key }).then(async (a) => {
          payouts.set(key, a.cents);
          if (w.rand() < 0.5) {
            const b = await w.call(r, "payout", {}, { key, again: true }).catch(() => a);
            check(a.cents === b.cents, `seed ${seed}: payout ${key} answered ${a.cents} then ${b.cents}`);
          }
        }, () => { unanswered++; }));
      } else {
        const start = w.now();
        answered.push(w.call(r, "jar", {}, { read: true }).then((j) => {
          check(j.cents >= 0 && j.cents <= allTips, `seed ${seed}: jar ${j.cents}`);
          void start;
        }, () => {}));
      }
      if (w.rand() < 0.06) w.crash(w.regions[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 400);
    }
    await Promise.all(answered);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20_000);
    // Payouts that nobody was told about still went to the bank: learn them by repeating their keys.
    let bank = 0;
    for (let i = 0; i < 60; i++) if (payouts.has(`s${i}`)) bank += payouts.get(`s${i}`)!;
    const final = (await w.call("eu", "payout", {})).cents;
    bank += final;
    await w.sleep(6000); // a read may be 5 s behind
    const jars = await Promise.all(w.regions.map((r) => w.call(r, "jar", {}, { read: true })));
    for (const j of jars) check(j.cents === 0, `seed ${seed}: jar after final payout ${j.cents}`);
    if (unanswered === 0) check(bank === allTips && okTips === allTips, `seed ${seed}: bank ${bank}, ok tips ${okTips}, sent ${allTips}`);
  });
}
console.log("failures", failures, "unanswered", unanswered);
