import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS, type Region } from "./kit/world.js";
import { object } from "./object.js";

const PARAMS = { options: ["a", "b", "c"] };
const LOSE = Number(process.env.LOSE ?? 0.08);
const med = (x: number[]) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)] ?? 0;

async function calm(seed: number) {
  const w = await world(object, PARAMS, seed);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: unknown, read = false) => {
      const t = w.now();
      const out = await w.call(r, op, args, { read });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    for (let i = 0; i < 15; i++) {
      const r = REGIONS[i % 3]!;
      assert.deepEqual(await timed(r, "vote", { pupil: `p${i}`, option: "a" }), { accepted: true });
      assert.deepEqual(await timed(r, "vote", { pupil: `p${i}`, option: "b" }), { accepted: false });
      await timed(r, "tally", {}, true);
    }
    await w.sleep(2000);
    for (const r of REGIONS) assert.deepEqual(await timed(r, "tally", {}, true), { counts: { a: 15, b: 0, c: 0 }, closed: false });
    for (const r of REGIONS) assert.deepEqual(await timed(r, "close", {}), { result: { a: 15, b: 0, c: 0 } });
    assert.deepEqual(await w.call("eu", "vote", { pupil: "late", option: "a" }), { accepted: false });
    console.log(Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, med(v)])));
  });
}

async function chaos(seed: number) {
  const w = await world(object, PARAMS, seed);
  await w.run(async () => {
    w.faults = { lose: LOSE, late: 0.05 };
    const accepted = new Map<string, string[]>(); // pupil -> options told "accepted"
    const unknown = new Set<string>(); // pupils with an unanswered vote
    const results: string[] = [];
    let failedReads = 0;
    const vote = async (r: Region, pupil: string, option: string) => {
      const key = w.newKey();
      try {
        const a = await w.call(r, "vote", { pupil, option }, { key });
        if (a.accepted) (accepted.get(pupil) ?? accepted.set(pupil, []).get(pupil)!).push(option);
        if (w.rand() < 0.3) assert.deepEqual(await w.call(r, "vote", { pupil, option }, { key, again: true }).catch(() => a), a);
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        unknown.add(pupil);
      }
    };
    const close = async (r: Region) => {
      try { results.push(JSON.stringify((await w.call(r, "close", {})).result)); } catch {}
    };
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < 60; i++) {
      const pupil = `p${Math.floor(w.rand() * 30)}`;
      jobs.push(vote(REGIONS[Math.floor(w.rand() * 3)]!, pupil, PARAMS.options[Math.floor(w.rand() * 3)]!));
      jobs.push(w.call(REGIONS[i % 3]!, "tally", {}, { read: true }).catch(() => failedReads++));
      if (i === 20) w.crash(REGIONS[seed % 3]!, 1500);
      if (i === 40) jobs.push(close("asia"), close("eu"));
      if (i === 50) w.crash(REGIONS[(seed + 1) % 3]!, 1500);
      await w.sleep(100);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    await close("us-east");
    assert.ok(results.length > 0);
    assert.equal(new Set(results).size, 1, "result changed");
    const result = JSON.parse(results[0]!);
    for (const [p, o] of accepted) assert.equal(o.length, 1, `${p} accepted twice`);
    const min = { a: 0, b: 0, c: 0 } as Record<string, number>;
    for (const [, o] of accepted) min[o[0]!]!++;
    const total = Object.values(result as Record<string, number>).reduce((x, y) => x + y, 0);
    for (const o of PARAMS.options) assert.ok(result[o] >= min[o]!, "accepted vote missing");
    // Extra votes can only be ones whose caller never got an answer.
    assert.ok(total - accepted.size <= [...unknown].filter((p) => !accepted.has(p)).length, "extra votes");
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "tally", {}, { read: true }), { counts: result, closed: true });
    if (seed % 10 === 0) console.log(seed, { accepted: accepted.size, unknown: unknown.size, total, failedReads });
  });
}

await calm(1);

for (let seed = 1; seed <= 60; seed++) await chaos(seed);
console.log("ok");

// A long outage of each region in turn, then all at once: nothing accepted is lost.
for (const down of REGIONS) {
  const w = await world(object, PARAMS, 7);
  await w.run(async () => {
    await w.call("eu", "vote", { pupil: "x", option: "a" });
    w.crash(down, 8000);
    const during = await Promise.allSettled(REGIONS.flatMap((r) => [w.call(r, "vote", { pupil: `y-${r}`, option: "b" }), w.call(r, "tally", {}, { read: true })]));
    console.log(down, "down:", during.map((d) => (d.status === "fulfilled" ? "ok" : "fail")).join(" "));
    await w.sleep(10000);
    for (const r of REGIONS) w.crash(r, 1000);
    await w.sleep(16000);
    const { result } = await w.call("asia", "close", {});
    assert.equal(result.a, 1);
    assert.ok(result.b >= during.filter((d, i) => i % 2 === 0 && d.status === "fulfilled").length);
    await w.sleep(6000); // a read may be up to 5 s behind the close
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "tally", {}, { read: true }), { counts: result, closed: true });
  });
}
console.log("outages ok");
