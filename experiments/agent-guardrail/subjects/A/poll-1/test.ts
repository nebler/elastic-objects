import { world } from "@kit/plain";
import type { Region } from "@kit/world";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
const options = ["a", "b", "c"];
const fail = (seed: number, m: string) => { throw new Error(`seed ${seed}: ${m}`); };

/** Calm run: answers, latency, tally. */
async function calm() {
  const w = await world(object, { options }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (name: string, r: Region, op: string, a: any, read = false) => {
      const t = w.now();
      const out = await w.call(r, op, a, { read });
      (lat[`${name} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    for (const r of R) await timed("tally-cold", r, "tally", {}, true);
    const votes = await Promise.all(Array.from({ length: 90 }, (_, i) => timed("vote", R[i % 3]!, "vote", { pupil: i === 0 ? "__proto__" : `p${i}`, option: options[i % 3] })));
    if (!votes.every((v) => v.accepted)) fail(1, "first vote refused");
    if ((await w.call("eu", "vote", { pupil: "p3", option: "b" })).accepted) fail(1, "double vote");
    await w.sleep(1000);
    for (let i = 0; i < 10; i++) for (const r of R) await timed("tally", r, "tally", {}, true);
    const c = await timed("close", "asia", "close", {});
    if (JSON.stringify(c) !== JSON.stringify({ result: { a: 30, b: 30, c: 30 } })) fail(1, JSON.stringify(c));
    for (const [k, v] of Object.entries(lat)) console.log(k, Math.round(v.sort((a, b) => a - b)[v.length >> 1]!));
  });
}

async function chaos(seed: number) {
  const w = await world(object, { options }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.06 };
    const yes = new Map<string, string>(); // key -> pupil, option
    const unknown = new Set<string>();
    const results: string[] = [];
    const closedSeen: { at: number }[] = [];
    let firstResultAt = Infinity;
    const jobs: Promise<void>[] = [];
    const history: { at: number; total: number }[] = [];
    for (let i = 0; i < 80; i++) {
      const key = `v${i}`, pupil = `p${i % 50}`, option = options[i % 3]!, r = R[Math.floor(w.rand() * 3)]!;
      jobs.push((async () => {
        await w.sleep(w.rand() * 6000);
        try {
          const a = await w.call(r, "vote", { pupil, option }, { key });
          if (a.accepted) yes.set(key, `${pupil} ${option}`);
          // a repeat after the answer
          if (w.rand() < 0.3) {
            await w.sleep(w.rand() * 5000);
            const b = await w.call(r, "vote", { pupil, option }, { key, again: true }).catch(() => a);
            if (b.accepted !== a.accepted) fail(seed, `repeat differs ${key}`);
          }
        } catch (e) { if (String(e).includes("seed")) throw e; unknown.add(option); }
      })());
    }
    for (let i = 0; i < 4; i++)
      jobs.push((async () => {
        await w.sleep(3000 + w.rand() * 5000);
        const a = await w.call(R[i % 3]!, "close", {}).catch(() => undefined);
        if (a) { results.push(JSON.stringify(a.result)); firstResultAt = Math.min(firstResultAt, w.now()); }
      })());
    jobs.push((async () => {
      for (let i = 0; i < 4; i++) { await w.sleep(w.rand() * 3000); w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000); }
    })());
    for (const r of R)
      jobs.push((async () => {
        for (let i = 0; i < 25; i++) {
          await w.sleep(500);
          const t = await w.once(r, "tally", {}).catch(() => undefined);
          if (t?.closed === false && w.now() - firstResultAt > 5100) fail(seed, `stale tally in ${r}`);
        }
      })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = await w.call("eu", "close", {});
    for (const x of results) if (x !== JSON.stringify(final.result)) fail(seed, "result changed");
    const pupils = [...yes.values()].map((v) => v.split(" ")[0]);
    if (new Set(pupils).size !== pupils.length) fail(seed, "pupil accepted twice");
    for (const o of options) {
      const told = [...yes.values()].filter((v) => v.endsWith(` ${o}`)).length;
      const got = final.result[o];
      if (got < told || (!unknown.size && got !== told)) fail(seed, `count ${o}: ${got} told ${told}`);
    }
    for (const r of R) {
      const t = await w.call(r, "tally", {}, { read: true });
      if (!t.closed || JSON.stringify(t.counts) !== JSON.stringify(final.result)) fail(seed, `tally in ${r}`);
    }
  });
}

await calm();
const N = 200;
for (let s = 1; s <= N; s++) await chaos(s);
console.log(`${N} chaos seeds passed`);
