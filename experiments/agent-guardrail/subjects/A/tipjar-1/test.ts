import { world } from "@kit/plain";
import { REGIONS, type Region, type World } from "@kit/world";
import { object } from "./object.js";

const check = (ok: boolean, what: string) => { if (!ok) throw new Error(what); };

async function chaos(seed: number) {
  const w: World = await world(object, {}, seed);
  await w.run(async () => {
    let tipped = 0, acked = 0, sent = 0, failedTips = 0, jars = 0, noJar = 0;
    const payouts = new Map<string, number>();
    const payKeys: [Region, string][] = [];
    const rr = () => REGIONS[Math.floor(w.rand() * 3)]!;
    w.faults = { lose: 0.1, late: 0.08 };
    const jobs: Promise<unknown>[] = [];
    const note = (k: string, c: number) => {
      check(!payouts.has(k) || payouts.get(k) === c, `seed ${seed}: payout ${k} answered ${payouts.get(k)} then ${c}`);
      payouts.set(k, c);
    };
    for (let i = 0; i < 250; i++) {
      const region = rr(), cents = 1 + Math.floor(w.rand() * 500), key = `t${i}`;
      sent += cents;
      jobs.push(w.call(region, "tip", { cents }, { key }).then(async () => {
        acked += cents;
        if (w.rand() < 0.2) await w.call(region, "tip", { cents }, { key, again: true }).catch(() => {});
      }, () => { failedTips++; }));
      if (i % 20 === 7) {
        const pr = rr(), pk = `p${i}`;
        payKeys.push([pr, pk]);
        for (let j = 0; j < 2; j++) jobs.push(w.call(pr, "payout", {}, { key: pk, again: j > 0 }).then((r) => note(pk, r.cents), () => {}));
        const pk2 = `q${i}`, pr2 = rr();
        payKeys.push([pr2, pk2]);
        jobs.push(w.call(pr2, "payout", {}, { key: pk2 }).then((r) => note(pk2, r.cents), () => {}));
      }
      if (i % 7 === 0) jobs.push(w.call(rr(), "jar", {}, { read: true }).then((r) => { jars++; check(r.cents >= 0 && r.cents <= sent, `seed ${seed}: jar ${r.cents}`); }, () => { noJar++; }));
      if (i % 80 === 40) w.crash(rr(), 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 80);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    // every payout key is repeated once more, so each one that ran is known
    for (const [r, k] of payKeys) note(k, (await w.call(r, "payout", {}, { key: k, again: true })).cents);
    const paid = [...payouts.values()].reduce((a, b) => a + b, 0);
    for (const r of REGIONS) {
      const { cents } = await w.call(r, "jar", {}, { read: true });
      // a tip that was never answered may or may not be in
      check(paid + cents >= acked && paid + cents <= sent, `seed ${seed} ${r}: paid ${paid} + jar ${cents}, acked ${acked} sent ${sent}`);
      if (!failedTips) check(paid + cents === sent, `seed ${seed} ${r}: exact ${paid + cents} != ${sent}`);
    }
    if (seed <= 2) console.log({ seed, sent, paid, failedTips, jars, noJar });
  });
}

async function calm() {
  const w = await world(object, {}, 7);
  await w.run(async () => {
    const times: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: unknown, read = false) => {
      const t = w.now();
      const out = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
      (times[`${r} ${op}`] ??= []).push(w.now() - t);
      return out;
    };
    let sent = 0, paid = 0;
    for (const r of REGIONS) await timed(r, "jar", {}, true); // right after start
    for (let i = 0; i < 40; i++) {
      await Promise.all(REGIONS.map((r) => timed(r, "tip", { cents: 100 })));
      sent += 300;
      await Promise.all(REGIONS.map((r) => timed(r, "jar", {}, true)));
      if (i % 4 === 0) for (const r of REGIONS) paid += (await timed(r, "payout", {})).cents;
      await w.sleep(100);
    }
    await w.sleep(5000);
    for (const r of REGIONS) paid += (await timed(r, "payout", {})).cents;
    check(paid === sent, `calm: ${paid} != ${sent}`);
    for (const [k, v] of Object.entries(times)) console.log(k, v.sort((a, b) => a - b)[v.length >> 1]!.toFixed(1));
  });
}

await calm();
for (let seed = 1; seed <= 60; seed++) await chaos(seed);
console.log("ok");
