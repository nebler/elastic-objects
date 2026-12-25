import assert from "node:assert/strict";
import { world } from "@kit/plain";
import type { Region, World } from "@kit/world";
import { object } from "./object.js";

const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;

async function calm(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    assert.deepEqual(await w.call("asia", "jar", {}, { read: true }), { cents: 0 });
    await w.sleep(1000);
    for (const r of w.regions) {
      const lat: Record<string, number[]> = { tip: [], jar: [], payout: [] };
      const timed = async (op: string, args: unknown, read = false) => {
        const t = w.now();
        const a = await w.call(r, op, args, { read });
        lat[op]!.push(w.now() - t);
        return a;
      };
      for (let i = 0; i < 20; i++) await timed("tip", { cents: 5 });
      for (let i = 0; i < 20; i++) await timed("jar", {}, true);
      for (let i = 0; i < 5; i++) await timed("payout", {});
      const m = [median(lat.tip!), median(lat.jar!), median(lat.payout!)];
      if (seed === 1) console.log(r, "median tip/jar/payout", m.map((x) => x.toFixed(1)).join(" "));
      assert(m[0]! < 50 && m[1]! < 30 && m[2]! < 1500);
    }
  });
}

/** Callers in all regions, repeats, loss, late messages and crashes. */
async function chaos(seed: number) {
  const w: World = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.1, late: 0.08 };
    /** key -> what was tipped, or what a payout was answered */
    const tips: { cents: number; ok: boolean; at: number; key: string }[] = [];
    const payouts = new Map<string, number>();
    const stray: Promise<unknown>[] = [];
    const unanswered: [Region, string][] = [];
    const region = () => w.regions[Math.floor(w.rand() * 3)]!;

    let inFlight = 0;
    const payout = async (r: Region) => {
      inFlight++;
      try { await onePayout(r); } finally { inFlight--; }
    };
    const onePayout = async (r: Region) => {
      const key = w.newKey();
      const started = w.now();
      const due = tips.filter((t) => t.ok && t.at < started - 5000).reduce((s, t) => s + t.cents, 0);
      const check = (a: { cents: number }) => {
        if (payouts.has(key)) assert.equal(a.cents, payouts.get(key), "a repeat got another answer");
        payouts.set(key, a.cents);
      };
      try {
        check(await w.call(r, "payout", {}, { key }));
      } catch (e: any) {
        if (e.code === "ERR_ASSERTION") throw e;
        unanswered.push([r, key]);
        return;
      }
      // Every tip that was old when this payout was asked for is gone by now: paid by it or before it.
      // Payouts that never answered may have paid some, so only check when there are none.
      const sent = [...payouts.values()].reduce((s, x) => s + x, 0);
      if (unanswered.length === 0 && inFlight === 1) assert(sent >= due, `payout left old tips: ${sent} < ${due}`);
      stray.push(w.call(r, "payout", {}, { key, again: true }).then(check, (e) => { if (e.code === "ERR_ASSERTION") throw e; }));
    };
    const tip = async (r: Region) => {
      const t = { cents: 1 + Math.floor(w.rand() * 500), ok: false, at: Infinity, key: w.newKey() };
      tips.push(t);
      try {
        await w.call(r, "tip", { cents: t.cents }, { key: t.key });
        t.ok = true;
        t.at = w.now();
        if (w.rand() < 0.2) stray.push(w.call(r, "tip", { cents: t.cents }, { key: t.key, again: true }).catch(() => {}));
      } catch {}
    };
    const jar = async (r: Region) => {
      try {
        const a = await w.call(r, "jar", {}, { read: true });
        const all = tips.reduce((s, t) => s + t.cents, 0);
        assert(Number.isInteger(a.cents) && a.cents >= 0 && a.cents <= all);
      } catch (e: any) {
        if (e.code === "ERR_ASSERTION") throw e;
      }
    };

    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 300; i++) {
      const x = w.rand();
      work.push(x < 0.75 ? tip(region()) : x < 0.85 ? payout(region()) : jar(region()));
      if (w.rand() < 0.02) w.crash(region(), 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 80);
    }
    await Promise.all(work);
    await Promise.all(stray);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);

    for (const [r, key] of unanswered) payouts.set(key, (await w.call(r, "payout", {}, { key, again: true })).cents);
    const final = (await w.call("eu", "payout", {})).cents;
    const sent = [...payouts.values()].reduce((s, x) => s + x, 0) + final;
    const ok = tips.filter((t) => t.ok).reduce((s, t) => s + t.cents, 0);
    const all = tips.reduce((s, t) => s + t.cents, 0);
    assert(sent >= ok && sent <= all, `sent ${sent}, ok ${ok}, all ${all}`);
    if (tips.every((t) => t.ok)) assert.equal(sent, all);
    await w.sleep(6000);
    for (const r of w.regions) assert.deepEqual(await w.call(r, "jar", {}, { read: true }), { cents: 0 });
  });
}

for (let s = 1; s <= 3; s++) await calm(s);
console.log("calm ok");
const N = Number(process.env.SEEDS ?? 30);
for (let s = 1; s <= N; s++) {
  try {
    await chaos(s);
  } catch (e) {
    console.log("seed", s);
    throw e;
  }
}
console.log("chaos ok", N, "seeds");
