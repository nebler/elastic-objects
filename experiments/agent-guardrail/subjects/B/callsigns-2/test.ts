import { world } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, msg: string) => { if (!ok && ++failures <= 10) console.log("FAIL", msg); };
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;

/* Calm: answers, latency, reads after idle time. */
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    for (const r of REGIONS) {
      const lat: Record<string, number[]> = { claim: [], release: [], lookup: [] };
      const timed = async (op: string, args: unknown, read = false) => {
        const t = w.now();
        const a = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
        lat[op]!.push(w.now() - t);
        return a;
      };
      for (let i = 0; i < 30; i++) {
        const sign = `${r}${i}`;
        check((await timed("claim", { sign, person: "a" })).ok, "claim free");
        check((await timed("claim", { sign, person: "a" })).ok, "claim own");
        check(!(await timed("claim", { sign, person: "b" })).ok, "claim taken");
        check(!(await timed("release", { sign, person: "b" })).ok, "release other");
        check((await timed("release", { sign, person: "a" })).ok, "release own");
        check((await timed("claim", { sign, person: "b" })).ok, "claim released");
        await w.sleep(i % 10 === 0 ? 20_000 : 700);
        const l = await timed("lookup", { sign }, true);
        if (i % 10 === 0) check(l.person === "b", "lookup");
      }
      console.log(r, Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, [median(v), Math.max(...v)]])));
    }
  });
}

/* Faults: many callers on few signs, repeats, crashes. */
let answered = 0, unanswered = 0, reads = 0, refused = 0;
for (let seed = 1; seed <= 25; seed++) {
  const w = await world(object, {}, seed);
  const signs = ["A", "B", "__proto__"];
  type Ev = { sign: string; person: string; op: string; ok: boolean | null; start: number; end: number };
  const evs: Ev[] = [];
  const seen: { sign: string; person: string | null; start: number; end: number }[] = [];
  await w.run(async () => {
    w.faults = { lose: 0.05, late: 0.04 };
    let done = false;
    const one = async (region: Region, person: string) => {
      for (let i = 0; i < 25; i++) {
        const sign = signs[Math.floor(w.rand() * signs.length)]!;
        const op = w.rand() < 0.55 ? "claim" : "release";
        const key = w.newKey(), start = w.now();
        const ev: Ev = { sign, person, op, ok: null, start, end: Infinity };
        evs.push(ev);
        try {
          const a = await w.call(region, op, { sign, person }, { key });
          ev.ok = a.ok; ev.end = w.now(); answered++;
          if (w.rand() < 0.2) {
            const b = await w.call(region, op, { sign, person }, { key, again: true }).catch(() => null);
            if (b) check(b.ok === a.ok, `seed ${seed} repeat changed`);
          }
        } catch { unanswered++; }
        await w.sleep(w.rand() * 600);
      }
    };
    const reader = async (region: Region) => {
      while (!done) {
        const sign = signs[Math.floor(w.rand() * 3)]!, start = w.now();
        try { const a = await w.once(region, "lookup", { sign }); seen.push({ sign, person: a.person, start, end: w.now() }); reads++; }
        catch { refused++; }
        await w.sleep(150);
      }
    };
    const chaos = async () => {
      while (!done) { await w.sleep(2000 + w.rand() * 4000); w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000); }
    };
    const readers = REGIONS.map(reader);
    const c = chaos();
    await Promise.all(REGIONS.flatMap((r) => [0, 1].map((i) => one(r, `${r}-${i}`))));
    done = true;
    await Promise.all([...readers, c]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15_000);
    for (const sign of signs) {
      const held = await Promise.all(REGIONS.map((r) => w.once(r, "lookup", { sign })));
      check(new Set(held.map((h) => h.person)).size === 1, `seed ${seed} copies differ on ${sign}`);
      const holder: string | null = held[0].person;
      // The history of this sign must agree with where it ended up.
      for (const p of REGIONS.flatMap((r) => [`${r}-0`, `${r}-1`])) {
        const mine = evs.filter((e) => e.sign === sign && e.person === p);
        const last = mine.at(-1);
        if (last?.ok == null) continue;
        if (mine.some((e) => e.ok === null)) continue; // a lost call may land at any time
        if (last.op === "release") check(holder !== p, `seed ${seed} ${p} released ${sign} but holds it`);
        else check((holder === p) === last.ok, `seed ${seed} ${p} claim ${sign} ok=${last.ok}, holder ${holder}`);
      }
      // A claim told ok stands for every read begun 5 s later, until that person next tries to release.
      for (const e of evs) {
        if (e.sign !== sign || e.op !== "claim" || !e.ok) continue;
        const next = evs.find((x) => x.sign === sign && x.person === e.person && x.op === "release" && x.start >= e.end);
        for (const s of seen)
          if (s.sign === sign && s.start > e.end + 5000 && s.end < (next?.start ?? Infinity))
            check(s.person === e.person, `seed ${seed} read ${s.person} while ${e.person} holds ${sign} (${s.start - e.end} ms)`);
      }
      // A free sign can be claimed from any region once calm.
      if (holder) check((await w.call("eu", "release", { sign, person: holder })).ok, "final release");
      check((await w.call(REGIONS[seed % 3]!, "claim", { sign, person: "z" })).ok, "final claim");
    }
  });
}
/* One region down for long: the others still read and write; it catches up. */
{
  const w = await world(object, {}, 99);
  await w.run(async () => {
    w.crash("asia", 30_000);
    await w.sleep(10_000);
    check((await w.once("eu", "claim", { sign: "Q", person: "a" }, { key: "q", first: true })).ok, "claim with asia down");
    await w.sleep(6000);
    for (const r of ["eu", "us-east"] as const) check((await w.once(r, "lookup", { sign: "Q" })).person === "a", "read with asia down");
    await w.sleep(30_000);
    check((await w.once("asia", "lookup", { sign: "Q" })).person === "a", "asia caught up");
  });
}
console.log({ answered, unanswered, reads, refused, failures });
process.exitCode = failures ? 1 : 0;
