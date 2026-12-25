import assert from "node:assert/strict";
import { world } from "@kit/elastic";
const REGIONS = ["us-east", "eu", "asia"] as const;
import { object } from "./object.js";

const OPTS = ["a", "b", "c"];
const med = (x: number[]) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)]!;

// calm: latency, idle reads, and late repeats
{
  const w = await world(object, { options: OPTS }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: (typeof REGIONS)[number], op: string, args: unknown, o = {}) => {
      const t = w.now();
      const v = await w.once(r, op, args, o);
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return v;
    };
    for (const idle of [0, 100, 3000, 20_000, 120_000, 900_000]) {
      await w.sleep(idle);
      for (const r of REGIONS) {
        await timed(r, "tally", {});
        assert.deepEqual(await timed(r, "vote", { pupil: `${r}${idle}`, option: "a" }, { key: `v${r}${idle}`, first: true }), { accepted: true });
      }
    }
    // the first vote's key is long forgotten
    assert.deepEqual(await w.call("us-east", "vote", { pupil: "us-east0", option: "a" }, { key: "vus-east0", again: true }), { accepted: true });
    assert.deepEqual(await w.call("eu", "vote", { pupil: "us-east0", option: "a" }), { accepted: false });
    for (const r of REGIONS) assert.deepEqual((await timed(r, "close", {}, { key: `c${r}` })).result, { a: 18, b: 0, c: 0 });
    for (const [k, v] of Object.entries(lat)) console.log(k, med(v), Math.max(...v));
  });
}

// faults: many pupils, double votes from two regions, close in the middle, crashes
let answered = 0, failedReads = 0;
for (let seed = 1; seed <= 40; seed++) {
  const w = await world(object, { options: OPTS }, seed);
  await w.run(async () => {
    const pick = <T>(x: readonly T[]) => x[Math.floor(w.rand() * x.length)]!;
    w.faults = { lose: 0.08, late: 0.05 };
    const yes = new Map<string, string[]>(), unknown = new Map<string, Set<string>>();
    const results: unknown[] = [];
    const jobs: Promise<unknown>[] = [];
    const vote = async (pupil: string) => {
      await w.sleep(w.rand() * 4000);
      const region = pick(REGIONS), option = pick(OPTS), key = w.newKey();
      try {
        const a = await w.call(region, "vote", { pupil, option }, { key });
        answered++;
        if (a.accepted) yes.set(pupil, [...(yes.get(pupil) ?? []), option]);
        if (w.rand() < 0.3) {
          await w.sleep(w.rand() * 30_000);
          const b = await w.call(region, "vote", { pupil, option }, { key, again: true }).catch(() => null);
          if (b) assert.deepEqual(b, a, `seed ${seed} repeat`);
        }
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        unknown.set(pupil, (unknown.get(pupil) ?? new Set()).add(option));
      }
    };
    for (let i = 0; i < 40; i++) { jobs.push(vote(`p${i}`)); if (i % 3 === 0) jobs.push(vote(`p${i}`)); }
    for (let i = 0; i < 3; i++) jobs.push((async () => {
      await w.sleep(1500 + w.rand() * 3000);
      try { results.push((await w.call(pick(REGIONS), "close", {})).result); } catch {}
    })());
    jobs.push((async () => { for (let i = 0; i < 3; i++) { await w.sleep(w.rand() * 2500); w.crash(pick(REGIONS), 1000 + w.rand() * 1000); } })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15_000);
    const result = (await w.call("eu", "close", {})).result;
    for (const r of results) assert.deepEqual(r, result, `seed ${seed} result changed`);
    const total = Object.values(result as Record<string, number>).reduce((a, b) => a + b, 0);
    for (const [p, o] of yes) assert.equal(o.length, 1, `seed ${seed} ${p} accepted twice`);
    const maybe = [...unknown.keys()].filter((p) => !yes.has(p)).length;
    assert.ok(total >= yes.size && total <= yes.size + maybe, `seed ${seed} total ${total} yes ${yes.size} maybe ${maybe}`);
    for (const o of OPTS) assert.ok((result as any)[o] >= [...yes.values()].filter((v) => v[0] === o).length, `seed ${seed} option ${o}`);
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "tally", {}, { read: true }), { counts: result, closed: true }, `seed ${seed} tally`);
    assert.deepEqual(await w.call("asia", "vote", { pupil: "late", option: "a" }), { accepted: false });
  });
}
console.log("ok; answered votes", answered);
