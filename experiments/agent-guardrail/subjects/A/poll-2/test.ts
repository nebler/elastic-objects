import assert from "node:assert/strict";
import { world } from "@kit/plain";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

const PARAMS = { options: ["a", "b", "c"] };
const pick = <T>(w: { rand(): number }, xs: readonly T[]) => xs[Math.floor(w.rand() * xs.length)]!;

// calm: answers and latencies
{
  const w = await world(object, PARAMS, 1);
  await w.run(async () => {
    await w.sleep(2000);
    for (const r of REGIONS) {
      let t = w.now();
      assert.deepEqual(await w.once(r, "vote", { pupil: `p-${r}`, option: "a" }, { key: `v-${r}`, first: true }), { accepted: true });
      const vote = w.now() - t;
      t = w.now();
      await w.once(r, "tally", {});
      console.log(r, "vote", vote.toFixed(0), "tally", (w.now() - t).toFixed(1));
    }
    assert.deepEqual(await w.call("asia", "vote", { pupil: "p-eu", option: "b" }), { accepted: false });
    assert.deepEqual(await w.call("eu", "vote", { pupil: "p-eu", option: "a" }, { key: "v-eu", again: true }), { accepted: true });
    const t = w.now();
    const c = await w.call("asia", "close", {});
    console.log("close", (w.now() - t).toFixed(0));
    assert.deepEqual(c, { result: { a: 3, b: 0, c: 0 } });
    assert.deepEqual(await w.call("eu", "close", {}), c);
    assert.deepEqual(await w.call("eu", "vote", { pupil: "late", option: "a" }), { accepted: false });
    await w.sleep(1000);
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "tally", {}, { read: true }), { counts: c.result, closed: true });
  });
}

// faults and crashes
let answered = 0, unanswered = 0;
for (let seed = 1; seed <= 150; seed++) {
  const w = await world(object, PARAMS, seed);
  await w.run(async () => {
    w.faults = { lose: 0.1, late: 0.1 };
    const yes = new Map<string, string>(); // pupil -> option told accepted
    const maybe = new Map<string, Set<string>>(); // pupil -> options with no answer
    const results: unknown[] = [];
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) {
      jobs.push((async () => {
        await w.sleep(w.rand() * 6000);
        const region = pick(w, REGIONS), pupil = `p${Math.floor(w.rand() * 30)}`, option = pick(w, PARAMS.options), key = `k${seed}-${i}`;
        try {
          const a = await w.call(region, "vote", { pupil, option }, { key });
          answered++;
          if (a.accepted) { assert.ok(!yes.has(pupil), `seed ${seed}: two yes`); yes.set(pupil, option); }
          if (w.rand() < 0.3) {
            const b = await w.call(region, "vote", { pupil, option }, { key, again: true }).catch(() => undefined);
            if (b) assert.deepEqual(b, a, `seed ${seed}: repeat differs`);
          }
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          unanswered++;
          maybe.set(pupil, (maybe.get(pupil) ?? new Set()).add(option));
        }
      })());
    }
    for (let i = 0; i < 4; i++) {
      jobs.push((async () => {
        await w.sleep(3000 + w.rand() * 4000);
        const r = await w.call(pick(w, REGIONS), "close", {}).catch(() => undefined);
        if (r) results.push(r.result);
      })());
    }
    jobs.push((async () => {
      await w.sleep(w.rand() * 6000);
      w.crash(pick(w, REGIONS), 1500);
      await w.sleep(1500 + w.rand() * 2000);
      w.crash("us-east", 1500);
    })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = (await w.call("eu", "close", {})).result;
    for (const r of results) assert.deepEqual(r, final, `seed ${seed}: result changed`);
    const lo: Record<string, number> = { a: 0, b: 0, c: 0 }, hi = { ...lo };
    for (const o of yes.values()) { lo[o]!++; hi[o]!++; }
    for (const [p, os] of maybe) if (!yes.has(p)) for (const o of os) hi[o]!++;
    for (const o of PARAMS.options) assert.ok(final[o] >= lo[o]! && final[o] <= hi[o]!, `seed ${seed}: count of ${o}`);
    await w.sleep(1000);
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "tally", {}, { read: true }), { counts: final, closed: true });
  });
}
console.log("ok; fault runs answered", answered, "unanswered", unanswered);
