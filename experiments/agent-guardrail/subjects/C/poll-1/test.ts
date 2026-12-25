import { world } from "@kit/elastic";
const REGIONS = ["us-east", "eu", "asia"] as const;
type Region = (typeof REGIONS)[number];
import { object } from "./object.js";
import assert from "node:assert";

const OPTS = ["a", "b", "c"];
const med = (x: number[]) => x.sort((a, b) => a - b)[x.length >> 1] ?? 0;

async function calm(seed: number) {
  const w = await world(object, { options: OPTS }, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    let failed = 0;
    const timed = async (r: Region, op: string, args: unknown, read = false) => {
      const t = w.now();
      try {
        const v = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
        (lat[`${r} ${op}`] ??= []).push(w.now() - t);
        return v;
      } catch (e) { failed++; if (failed < 3) console.log(op, r, String(e)); return null; }
    };
    let accepted = 0;
    for (let i = 0; i < 100; i++) {
      const r = REGIONS[i % 3]!;
      const v = await timed(r, "vote", { pupil: `p${i}`, option: OPTS[i % 3] });
      if (v?.accepted) accepted++;
      await timed(r, "tally", {}, true);
      await w.sleep(100);
      if (i % 25 === 0) await w.sleep(12000);
    }
    const c = await timed("asia", "close", {});
    for (const k in lat) console.log(k, med(lat[k]!), Math.max(...lat[k]!));
    console.log("calm", { failed, accepted, c });
    assert.equal(failed, 0);
    assert.equal(accepted, 100);
  });
}

async function chaos(seed: number) {
  const w = await world(object, { options: OPTS }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    const yes = new Map<string, string>();
    const results: string[] = [];
    let unanswered = 0, stale = 0;
    const voted: { t: number; n: number }[] = [];
    const jobs: Promise<void>[] = [];
    const vote = async (i: number) => {
      const pupil = `p${Math.floor(w.rand() * 40)}`, option = OPTS[i % 3]!, region = REGIONS[Math.floor(w.rand() * 3)]!;
      await w.sleep(w.rand() * 15000);
      const key = w.newKey();
      try {
        const v = await w.call(region, "vote", { pupil, option }, { key });
        if (v.accepted) { assert(!yes.has(pupil), "two accepted " + pupil); yes.set(pupil, option); voted.push({ t: w.now(), n: 1 }); }
        if (w.rand() < 0.2) {
          try { assert.deepStrictEqual(await w.call(region, "vote", { pupil, option }, { key, again: true }), v); }
          catch (e: any) { if (e.code === "ERR_ASSERTION") throw e; }
        }
      } catch (e: any) { if (e.code === "ERR_ASSERTION") throw e; unanswered++; }
    };
    for (let i = 0; i < 120; i++) jobs.push(vote(i));
    for (let i = 0; i < 4; i++) jobs.push((async () => {
      await w.sleep(9000 + w.rand() * 8000);
      try { results.push(JSON.stringify((await w.call(REGIONS[i % 3]!, "close", {})).result)); } catch { unanswered++; }
    })());
    for (let i = 0; i < 80; i++) jobs.push((async () => {
      await w.sleep(w.rand() * 30000);
      const t = w.now();
      try {
        const v = await w.call(REGIONS[i % 3]!, "tally", {}, { read: true });
        const total = Object.values(v.counts as Record<string, number>).reduce((a, b) => a + b, 0);
        if (voted.filter((x) => x.t < t - 5000).length > total) stale++;
      } catch {}
    })());
    jobs.push((async () => { for (let i = 0; i < 4; i++) { await w.sleep(4000); w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1500); } })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = (await w.call("eu", "close", {})).result;
    for (const r of results) assert.equal(r, JSON.stringify(final), "result changed");
    const total = Object.values(final as Record<string, number>).reduce((a, b) => a + b, 0);
    // With every call answered, the result is exactly the accepted votes.
    if (unanswered === 0) for (const o of OPTS) assert.equal(final[o], [...yes.values()].filter((v) => v === o).length);
    for (const o of OPTS) assert(final[o] >= [...yes.values()].filter((v) => v === o).length);
    for (const r of REGIONS) assert.deepStrictEqual(await w.call(r, "tally", {}, { read: true }), { counts: final, closed: true });
    assert.equal(stale, 0, "stale reads");
    console.log("seed", seed, { yes: yes.size, total, unanswered, results: results.length });
  });
}

for (let s = 1; s <= 2; s++) await calm(s);
for (let s = 1; s <= Number(process.env.SEEDS ?? 15); s++) await chaos(s);
for (let s = 1; s <= 3; s++) await burst(s);
console.log("ok");

/** Many first votes at once, then long silence, then reads and a close. No faults: every single send must be answered. */
async function burst(seed: number) {
  const w = await world(object, { options: OPTS }, seed);
  await w.run(async () => {
    let failed = 0;
    const send = async (r: Region, op: string, args: unknown, read = false) => {
      const t = w.now();
      try { const v = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true }); return { v, ms: w.now() - t }; }
      catch (e) { if (++failed < 4) console.log(op, r, String(e)); return { v: null, ms: w.now() - t }; }
    };
    const out = await Promise.all(Array.from({ length: 900 }, (_, i) => send(REGIONS[i % 3]!, "vote", { pupil: `q${i}`, option: OPTS[i % 3] })));
    const ms = out.map((o) => o.ms);
    await w.sleep(600_000);
    const tallies = await Promise.all(REGIONS.map((r) => send(r, "tally", {}, true)));
    const c = await send("eu", "close", {});
    await w.sleep(5000);
    const after = await Promise.all(REGIONS.map((r) => send(r, "tally", {}, true)));
    console.log("burst", { failed, medVote: med(ms), tallies: tallies.map((t) => t.ms), close: c.ms, result: c.v?.result, closed: after.map((a) => a.v?.closed) });
    assert.equal(failed, 0);
  });
}
