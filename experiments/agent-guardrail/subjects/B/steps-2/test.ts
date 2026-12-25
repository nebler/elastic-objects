import assert from "node:assert/strict";
import { world } from "@kit/elastic";

const REGIONS = ["us-east", "eu", "asia"] as const;
import { object } from "./object.js";

const names = ["", "__proto__", "constructor", "ann", "bob", "cat", "dan", "eve"];
const pick = <T>(w: { rand(): number }, a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
const pct = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// calm: exact answers, every call answered, latency
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: (typeof REGIONS)[number], op: string, args: unknown, read = false) => {
      const t = w.now();
      const out = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    for (const r of REGIONS) assert.deepEqual(await timed(r, "team", {}, true), { steps: 0 });
    const best = new Map<string, number>();
    for (let i = 0; i < 300; i++) {
      const walker = pick(w, names), steps = Math.floor(w.rand() * 10000), r = pick(w, REGIONS);
      best.set(walker, Math.max(best.get(walker) ?? 0, steps));
      assert.deepEqual(await timed(r, "report", { walker, steps }), { ok: true });
      await timed(pick(w, REGIONS), "standing", { walker }, true);
      await timed(pick(w, REGIONS), "team", {}, true);
      if (i % 50 === 0) await w.sleep(20000); else await w.sleep(w.rand() * 200);
    }
    await w.sleep(60000);
    for (const r of REGIONS) {
      for (const [walker, steps] of best) assert.deepEqual(await timed(r, "standing", { walker }, true), { steps });
      assert.deepEqual(await timed(r, "team", {}, true), { steps: [...best.values()].reduce((a, b) => a + b, 0) });
      assert.deepEqual(await timed(r, "standing", { walker: "nobody" }, true), { steps: 0 });
    }
    console.log("median ms", Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, pct(v)])));
  });
}

// faults: loss, late messages, crashes, repeats; standings and team after calm; no read over 5 s behind
let failedReads = 0, reads = 0, failedReports = 0;
for (let seed = 1; seed <= 12; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const acked: { walker: string; steps: number; at: number }[] = [];
    const best = new Map<string, number>(), sent = new Map<string, number>();
    w.faults = { lose: 0.08, late: 0.05 };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 200; i++) {
      const walker = pick(w, names), steps = Math.floor(w.rand() * 10000), r = pick(w, REGIONS), key = w.newKey();
      sent.set(walker, Math.max(sent.get(walker) ?? 0, steps));
      jobs.push((async () => {
        try {
          assert.deepEqual(await w.call(r, "report", { walker, steps }, { key }), { ok: true });
          best.set(walker, Math.max(best.get(walker) ?? 0, steps));
          acked.push({ walker, steps, at: w.now() });
          if (w.rand() < 0.2) await w.call(r, "report", { walker, steps }, { key, again: true }).catch(() => {});
        } catch { failedReports++; }
      })());
      jobs.push((async () => {
        const start = w.now(), rr = pick(w, REGIONS);
        const must = Math.max(0, ...acked.filter((a) => a.walker === walker && a.at <= start - 5000).map((a) => a.steps));
        reads++;
        try {
          const out = await w.once(rr, "standing", { walker });
          assert.ok(out.steps >= must, `seed ${seed}: stale read ${out.steps} < ${must}`);
          assert.ok(out.steps <= (sent.get(walker) ?? 0));
        } catch (e) { if (e instanceof assert.AssertionError) throw e; failedReads++; }
      })());
      if (w.rand() < 0.03) w.crash(pick(w, REGIONS), 1000 + w.rand() * 1000);
      await w.sleep(w.rand() * 250);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const r of REGIONS) {
      let sum = 0;
      for (const walker of names) {
        const { steps } = await w.call(r, "standing", { walker }, { read: true });
        assert.ok(steps >= (best.get(walker) ?? 0) && steps <= (sent.get(walker) ?? 0), `seed ${seed} ${r} ${walker}`);
        sum += steps;
      }
      assert.deepEqual(await w.call(r, "team", {}, { read: true }), { steps: sum });
    }
  });
}
console.log("ok", { reads, failedReads, failedReports });
