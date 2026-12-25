import { world } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, what: string) => { if (!ok) { failures++; if (failures < 15) console.log("FAIL", what); } };
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;

// calm: answers, latency, shapes
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: any) => {
      const t = w.now();
      const out = await w.once(r, op, args, op === "lookup" ? {} : { key: w.newKey(), first: true });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return out;
    };
    for (let i = 0; i < 100; i++) {
      for (const r of REGIONS) {
        const sign = `S${i}-${r}`;
        check((await timed(r, "claim", { sign, person: "a" })).ok, "free claim");
        check((await timed(r, "claim", { sign, person: "a" })).ok, "own claim");
        check(!(await timed(r, "claim", { sign, person: "b" })).ok, "taken");
        await timed(r, "lookup", { sign });
        check(!(await timed(r, "release", { sign, person: "b" })).ok, "foreign release");
        check((await timed(r, "release", { sign, person: "a" })).ok, "release");
      }
      if (i % 20 === 0) await w.sleep(20000);
    }
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", median(v), "max", Math.max(...v));
    check((await w.call("eu", "claim", { sign: "__proto__", person: "p" })).ok, "proto");
    await w.sleep(1500);
    check((await w.call("asia", "lookup", { sign: "__proto__" }, { read: true })).person === "p", "lookup proto");
    check((await w.call("asia", "lookup", { sign: "constructor" }, { read: true })).person === null, "lookup none");
  });
}

// faults: exclusivity as seen by callers, repeats, crashes, convergence
let answered = 0, unanswered = 0, reads = 0, readFails = 0;
for (let seed = 1; seed <= 15; seed++) {
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    const signs = ["A", "B", "C"];
    // per (sign, person): one actor, so what it was told is known to it
    const holds = new Map<string, Set<string>>(signs.map((s) => [s, new Set()]));
    const history: { t0: number; t1: number; sign: string; person: string | null }[] = [];
    const actor = async (person: string, region: Region, sign: string) => {
      for (let i = 0; i < 12; i++) {
        await w.sleep(w.rand() * 800);
        const key = w.newKey();
        try {
          const c = await w.call(region, "claim", { sign, person }, { key });
          answered++;
          const c2 = await w.call(region, "claim", { sign, person }, { key, again: true }).catch(() => c);
          check(c2.ok === c.ok, `seed ${seed} repeat claim differs`);
          if (!c.ok) continue;
          holds.get(sign)!.add(person);
          check(holds.get(sign)!.size === 1, `seed ${seed} two holders of ${sign}: ${[...holds.get(sign)!]}`);
          await w.sleep(w.rand() * 1500);
          holds.get(sign)!.delete(person); // from here on the release may have happened
          const rk = w.newKey();
          let r: any;
          for (;;) {
            try { r = await w.call(region, "release", { sign, person }, { key: rk, again: r === null }); break; }
            catch { r = null; await w.sleep(1000); }
          }
          check(r.ok, `seed ${seed} release of held sign refused`);
        } catch { unanswered++; }
      }
    };
    let done = false;
    const chaos = async () => {
      while (!done) {
        await w.sleep(1000 + w.rand() * 3000);
        w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 500 + w.rand() * 1500);
      }
    };
    const reader = async () => {
      while (!done) {
        await w.sleep(100);
        try { await w.once(REGIONS[Math.floor(w.rand() * 3)]!, "lookup", { sign: "A" }); reads++; } catch { readFails++; }
      }
    };
    const c = chaos(), rd = reader();
    await Promise.all(REGIONS.flatMap((r) => signs.flatMap((s) => [actor(`${r}-${s}-1`, r, s), actor(`${r}-${s}-2`, r, s)])));
    done = true;
    await Promise.all([c, rd]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const sign of signs) {
      const seen = await Promise.all(REGIONS.map((r) => w.call(r, "lookup", { sign }, { read: true })));
      check(new Set(seen.map((x) => x.person)).size === 1, `seed ${seed} regions disagree on ${sign}`);
      for (const r of REGIONS) {
        const h = seen[0].person;
        if (h) check((await w.call(r, "release", { sign, person: h })).ok, "cleanup release");
        check((await w.call(r, "claim", { sign, person: `n-${r}` })).ok, `seed ${seed} free sign not claimable from ${r}`);
        check((await w.call(r, "release", { sign, person: `n-${r}` })).ok, "release after");
        seen[0].person = null;
      }
    }
  });
}
console.log({ answered, unanswered, reads, readFails, failures });
if (failures) process.exit(1);

// idle, then read: must be answered when nothing is wrong. Under faults: never more than 5 s behind.
{
  const w = await world(object, {}, 99);
  await w.run(async () => {
    for (let i = 0; i < 100; i++) {
      await w.sleep(w.rand() * 30000);
      for (const r of REGIONS) {
        try { await w.once(r, "lookup", { sign: "Z" }); } catch (e) { check(false, `calm read failed ${e}`); }
      }
    }
  });
  const why: Record<string, number> = {};
  let checked = 0;
  for (let seed = 200; seed < 210; seed++) {
    const w = await world(object, {}, seed);
    await w.run(async () => {
      w.faults = { lose: 0.2, late: 0.1 };
      // one writer: each person is the holder from the start of its claim to the end of its release
      const spans: { p: string; from: number; to: number }[] = [];
      let done = false;
      const writer = async () => {
        for (let i = 0; i < 40; i++) {
          const span = { p: `p${i}`, from: w.now(), to: Infinity };
          spans.push(span);
          try {
            await w.call("us-east", "claim", { sign: "Z", person: span.p });
            await w.sleep(w.rand() * 3000);
            await w.call("us-east", "release", { sign: "Z", person: span.p });
            span.to = w.now();
          } catch { break; }
          await w.sleep(w.rand() * 3000);
        }
        done = true;
      };
      const reader = async (r: Region) => {
        while (!done) {
          await w.sleep(w.rand() * 500);
          const t0 = w.now();
          try {
            const { person } = await w.once(r, "lookup", { sign: "Z" });
            const lo = t0 - 5000, hi = w.now();
            checked++;
            if (person !== null) check(spans.some((s) => s.p === person && s.from <= hi && s.to >= lo), `seed ${seed} ${r} old holder ${person}`);
          } catch (e: any) { why[`${e.code} ${e.message.slice(0, 60)}`] = (why[`${e.code} ${e.message.slice(0, 60)}`] ?? 0) + 1; }
        }
      };
      await Promise.all([writer(), reader("eu"), reader("asia"), reader("us-east")]);
    });
  }
  console.log({ checked, why, failures });
  if (failures) process.exit(1);
}
