import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { object } from "./object.js";

const R = ["us-east", "eu", "asia"] as const;

async function basics() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const c = (r: any, op: string, sign: string, person?: string, o: any = {}) =>
      w.call(r, op, person === undefined ? { sign } : { sign, person }, o);
    const look = async (r: any, sign: string) => (await c(r, "lookup", sign, undefined, { read: true })).person;
    for (const sign of ["KX7QT", "__proto__", "constructor", ""]) {
      assert.equal(await look("eu", sign), null);
      assert.deepEqual(await c("asia", "claim", sign, "ann"), { ok: true });
      assert.deepEqual(await c("eu", "claim", sign, "bob"), { ok: false });
      assert.deepEqual(await c("eu", "claim", sign, "ann"), { ok: true });
      assert.deepEqual(await c("eu", "release", sign, "bob"), { ok: false });
      assert.deepEqual(await c("eu", "release", sign, "ann", { key: "rel" + sign }), { ok: true });
      assert.deepEqual(await c("eu", "claim", sign, "bob"), { ok: true });
      assert.deepEqual(await c("eu", "release", sign, "ann", { key: "rel" + sign, again: true }), { ok: true });
      await w.sleep(2000);
      for (const r of R) assert.equal(await look(r, sign), "bob");
      assert.deepEqual(await c("us-east", "release", sign, "bob"), { ok: true });
      await w.sleep(2000);
      for (const r of R) assert.equal(await look(r, sign), null);
    }
    await w.sleep(600_000);
    for (const r of R) {
      for (const [op, args] of [["lookup", { sign: "a" }], ["claim", { sign: "q" + r, person: "p" }], ["release", { sign: "q" + r, person: "p" }]] as const) {
        const t = w.now();
        await w.once(r, op, args, op === "lookup" ? {} : { key: w.newKey(), first: true });
        console.log(r, op, Math.round(w.now() - t), "ms");
      }
    }
  });
  console.log("basics ok");
}

/** Random callers under loss, late messages and crashes, checked against what was answered. */
async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  const signs = ["A", "B", "C"];
  let done = 0, failed = 0, reads = 0, refusedReads = 0;
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    let stop = false;
    // the history of each sign as told to lookups is bounded by what the holders themselves know
    const owned = new Map<string, { who: string; since: number }>();
    const actor = async (i: number) => {
      const person = "p" + i, region = R[i % 3]!;
      while (!stop) {
        const sign = signs[Math.floor(w.rand() * signs.length)]!;
        try {
          const a = await w.call(region, "claim", { sign, person });
          done++;
          if (a.ok) {
            assert.ok(!owned.has(sign), `seed ${seed}: two holders of ${sign}`);
            const mine = { who: person, since: w.now() };
            owned.set(sign, mine);
            await w.sleep(w.rand() * 9000);
            const t = w.now();
            try {
              const l = await w.once(region, "lookup", { sign });
              reads++;
              if (t - mine.since > 5000) assert.equal(l.person, person, `seed ${seed}: stale lookup of ${sign}`);
            } catch (e) { if (e instanceof assert.AssertionError) throw e; refusedReads++; }
            owned.delete(sign); // about to release
            // a release is repeated until answered
            const key = w.newKey();
            for (let n = 0; ; n++) {
              try {
                const r = await w.call(region, "release", { sign, person }, { key, again: n > 0 });
                assert.ok(r.ok, `seed ${seed}: holder could not release ${sign}`);
                break;
              } catch (e) { if (e instanceof assert.AssertionError) throw e; failed++; }
            }
          }
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          failed++;
          // the claim may have run: give it up
          const key = w.newKey();
          for (let n = 0; ; n++) {
            try { await w.call(region, "release", { sign, person }, { key, again: n > 0 }); break; } catch {}
          }
        }
        await w.sleep(w.rand() * 1000);
      }
    };
    const crasher = async () => {
      while (!stop) {
        await w.sleep(3000 + w.rand() * 5000);
        w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    };
    const all = Promise.all([...Array.from({ length: 9 }, (_, i) => actor(i)), crasher()]);
    await w.sleep(90_000);
    stop = true;
    w.faults = { lose: 0, late: 0 };
    await all;
    await w.sleep(15_000);
    for (const sign of signs) {
      for (const r of R) assert.deepEqual(await w.call(r, "lookup", { sign }, { read: true }), { person: null }, `seed ${seed}: ${sign} not free`);
      assert.deepEqual(await w.call("asia", "claim", { sign, person: "z" }), { ok: true });
    }
  });
  console.log("chaos", seed, "ok", { done, failed, reads, refusedReads });
}

await basics();
for (let s = 1; s <= 6; s++) await chaos(s);

/** Without faults every single try is answered, also after a crash and after faults have stopped. */
async function calm(seed: number) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.3, late: 0.2 };
    await Promise.allSettled(R.map((r) => w.call(r, "claim", { sign: "A", person: r })));
    for (const r of R) w.crash(r, 1500);
    await w.sleep(1500);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15_000);
    for (let i = 0; i < 600; i++) {
      await w.sleep(w.rand() * (i % 100 === 0 ? 120_000 : 700));
      const r = R[i % 3]!;
      await w.once(r, "lookup", { sign: "A" });
      await w.once(r, i % 2 ? "claim" : "release", { sign: "B", person: r }, { key: w.newKey(), first: true });
    }
  });
  console.log("calm", seed, "ok");
}
for (let s = 1; s <= 4; s++) await calm(s);
