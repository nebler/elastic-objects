import assert from "node:assert/strict";
import { world } from "@kit/elastic";
import { REGIONS } from "./kit/world.js";
import { object } from "./object.js";

const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)]!;

// Latency and answers, without faults.
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (name: string, f: () => Promise<unknown>) => {
      const t = w.now();
      const r = await f();
      (lat[name] ??= []).push(w.now() - t);
      return r;
    };
    await w.sleep(2000);
    for (let i = 0; i < 20; i++)
      for (const g of REGIONS) {
        assert.deepEqual(await timed(`enter ${g}`, () => w.call(g, "enter", { person: `${g}${i % 15}` })), { ok: true });
        assert.deepEqual(await timed(`status ${g}`, () => w.call(g, "status", {}, { read: true })), { drawn: false, winner: null });
        await w.sleep(100);
      }
    const ds = await Promise.all(REGIONS.map((g) => timed(`draw ${g}`, () => w.call(g, "draw", {})))) as any[];
    assert.deepEqual(ds[1], ds[0]);
    assert.deepEqual(ds[2], ds[0]);
    assert.equal(ds[0].entrants.length, 45);
    await w.sleep(5000);
    for (const g of REGIONS) {
      assert.deepEqual(await w.call(g, "status", {}, { read: true }), { drawn: true, winner: ds[0].winner });
      assert.deepEqual(await w.call(g, "enter", { person: "late" }), { ok: false });
      assert.deepEqual(await timed(`redraw ${g}`, () => w.call(g, "draw", {})), ds[0]);
    }
    console.log(Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, median(v)])));
  });
}

// Faults, crashes and repeats.
const totals = { runs: 0, drawFail: 0, enterFail: 0, readFail: 0 };
for (let seed = Number(process.env.FROM ?? 1); seed <= Number(process.env.SEEDS ?? 10); seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const entered = new Set<string>();
    const sure: { person: string; at: number }[] = [];
    const draws: any[] = [];
    let pressed = Infinity;
    let firstDrawAnswered = Infinity;
    const winners: { winner: string }[] = [];
    await w.call("eu", "enter", { person: "first" });
    entered.add("first");
    sure.push({ person: "first", at: w.now() });
    w.faults = { lose: 0.08, late: 0.05 };
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) {
      const g = REGIONS[Math.floor(w.rand() * 3)]!;
      const at = w.rand() * 8000;
      const person = `p${Math.floor(w.rand() * 30)}`;
      jobs.push((async () => {
        await w.sleep(at);
        entered.add(person);
        const key = w.newKey();
        try {
          const a = await w.call(g, "enter", { person }, { key });
          if (a.ok) sure.push({ person, at: w.now() });
          if (w.rand() < 0.3) assert.deepEqual(await w.call(g, "enter", { person }, { key, again: true }).catch(() => a), a);
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          totals.enterFail++;
        }
      })());
    }
    for (let i = 0; i < 4; i++) {
      const g = REGIONS[Math.floor(w.rand() * 3)]!;
      const at = 3000 + (i < 2 ? 0 : w.rand() * 8000);
      jobs.push((async () => {
        await w.sleep(at);
        pressed = Math.min(pressed, w.now());
        try {
          draws.push(await w.call(g, "draw", {}));
          firstDrawAnswered = Math.min(firstDrawAnswered, w.now());
        } catch { totals.drawFail++; }
      })());
    }
    for (let i = 0; i < 30; i++) {
      const at = w.rand() * 20000;
      jobs.push((async () => {
        await w.sleep(at);
        const began = w.now();
        try {
          const s = await w.call(REGIONS[i % 3]!, "status", {}, { read: true });
          if (s.drawn) winners.push(s);
          else assert(!(began > firstDrawAnswered + 5000), `seed ${seed}: status stale`);
        } catch (e) {
          if (e instanceof assert.AssertionError) throw e;
          totals.readFail++;
        }
      })());
    }
    jobs.push((async () => {
      await w.sleep(w.rand() * 9000);
      w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
    })());
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = await w.call("us-east", "draw", {});
    for (const d of draws) assert.deepEqual(d, final, `seed ${seed}: two draws`);
    for (const s of winners) assert.equal(s.winner, final.winner, `seed ${seed}: status winner`);
    assert(final.entrants.includes(final.winner));
    assert.equal(new Set(final.entrants).size, final.entrants.length);
    for (const p of final.entrants) assert(entered.has(p), `seed ${seed}: ${p} did not enter`);
    for (const s of sure) if (s.at < pressed) assert(final.entrants.includes(s.person), `seed ${seed}: ${s.person} missing`);
    for (const g of REGIONS) assert.deepEqual(await w.call(g, "status", {}, { read: true }), { drawn: true, winner: final.winner });
  });
  totals.runs++;
}
console.log(totals);
