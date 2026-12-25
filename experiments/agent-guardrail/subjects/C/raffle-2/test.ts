import assert from "node:assert/strict";
import { REGIONS, type Region } from "@kit/world";
import { world } from "@kit/elastic";
import { object } from "./object.js";

const median = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)]!;

// calm: latency and the rules
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (name: string, f: () => Promise<any>) => {
      const t = w.now();
      const r = await f();
      (lat[name] ??= []).push(w.now() - t);
      return r;
    };
    for (let i = 0; i < 30; i++) {
      for (const r of REGIONS) {
        assert.deepEqual(await timed(`enter ${r}`, () => w.call(r, "enter", { person: `p${i}-${r}` })), { ok: true });
        assert.deepEqual(await timed(`status ${r}`, () => w.call(r, "status", {}, { read: true })), { drawn: false, winner: null });
      }
      await w.sleep(100);
    }
    await w.sleep(8000);
    const last = await Promise.all(REGIONS.map((r) => w.call(r, "enter", { person: `last-${r}` })));
    assert.ok(last.every((x) => x.ok));
    const draws = await Promise.all(REGIONS.map((r) => timed(`draw ${r}`, () => w.call(r, "draw", {}))));
    for (const d of draws) assert.deepEqual(d, draws[0]);
    assert.equal(draws[0].entrants.length, 93);
    await w.sleep(2000);
    for (const r of REGIONS) {
      assert.deepEqual(await w.call(r, "enter", { person: "late" }), { ok: false });
      assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: draws[0].winner });
      assert.deepEqual(await timed(`draw again ${r}`, () => w.call(r, "draw", {})), draws[0]);
    }
    for (const [k, v] of Object.entries(lat)) console.log(k, median(v));
  });
}

// faults: loss, late messages, crashes, repeats
const stats = { seeds: 0, draws: 0, drawFailed: 0, statusFailed: 0, winners: new Set<string>() };
const SEEDS = Number(process.env.SEEDS ?? 60);
for (let seed = 1; seed <= SEEDS; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    const pick = (): Region => REGIONS[Math.floor(w.rand() * 3)]!;
    const promised = new Set<string>();
    const tried = new Set<string>(["first"]);
    const draws: any[] = [];
    const jobs: Promise<unknown>[] = [];
    let pressed = false;
    await w.call("eu", "enter", { person: "first" });
    promised.add("first");
    w.faults = { lose: 0.08, late: 0.05 };
    const enter = (person: string) => {
      tried.add(person);
      const region = pick(), key = w.newKey();
      jobs.push(
        w.call(region, "enter", { person }, { key }).then(
          async (a) => {
            if (a.ok && !pressed) promised.add(person);
            if (w.rand() < 0.2) {
              const b = await w.call(region, "enter", { person }, { key, again: true }).catch(() => null);
              if (b) assert.deepEqual(b, a, `seed ${seed}: repeat differs`);
            }
          },
          () => {},
        ),
      );
    };
    const status = () => jobs.push(w.call(pick(), "status", {}, { read: true }).then((s) => {
      if (s.drawn) draws.push({ status: s.winner });
    }, () => void stats.statusFailed++));
    const draw = () => {
      pressed = true;
      jobs.push(w.call(pick(), "draw", {}).then((d) => void draws.push(d), () => void stats.drawFailed++));
    };
    for (let i = 0; i < 60; i++) {
      enter(`p${Math.floor(w.rand() * 30)}`);
      status();
      if (w.rand() < 0.04) w.crash(pick(), 500 + w.rand() * 1500);
      if (i === 40) { draw(); draw(); }
      if (i > 40 && w.rand() < 0.1) draw();
      await w.sleep(w.rand() * 300);
    }
    await Promise.all(jobs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = await w.call("asia", "draw", {});
    for (const p of promised) assert.ok(final.entrants.includes(p), `seed ${seed}: ${p} was promised`);
    assert.equal(new Set(final.entrants).size, final.entrants.length);
    assert.ok(final.entrants.every((p: string) => tried.has(p)));
    assert.ok(final.entrants.includes(final.winner));
    for (const d of draws) {
      if ("status" in d) assert.equal(d.status, final.winner, `seed ${seed}`);
      else assert.deepEqual(d, final, `seed ${seed}`);
    }
    for (const r of REGIONS) assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: true, winner: final.winner });
    stats.seeds++;
    stats.draws += draws.length;
    stats.winners.add(final.winner);
  });
}
console.log({ ...stats, winners: stats.winners.size });

// after a long quiet time, and right after a restart, calls are still answered
{
  const w = await world(object, {}, 7);
  await w.run(async () => {
    await w.call("eu", "enter", { person: "ann" });
    await w.sleep(600_000);
    for (const r of REGIONS) {
      const t = w.now();
      await w.once(r, "status", {});
      await w.once(r, "enter", { person: r }, { key: w.newKey(), first: true });
      console.log("after quiet", r, w.now() - t);
    }
    await w.sleep(2000);
    for (const r of REGIONS) {
      w.crash(r, 1000);
      await w.sleep(1500);
      assert.deepEqual(await w.call(r, "status", {}, { read: true }), { drawn: false, winner: null });
    }
    const d = await w.call("asia", "draw", {});
    assert.deepEqual(d.entrants, ["ann", "asia", "eu", "us-east"]);
    console.log("quiet and restart ok");
  });
}
