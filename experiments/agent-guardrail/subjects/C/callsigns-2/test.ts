import { world } from "@kit/elastic";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const bad: string[] = [];
const check = (c: boolean, m: string) => { if (!c) bad.push(m); };

async function basic() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    for (const r of REGIONS) {
      const lat: Record<string, number[]> = {};
      const timed = async (op: string, args: unknown) => {
        const t = w.now();
        const out = await w.once(r, op, args, op === "lookup" ? {} : { key: w.newKey(), first: true });
        (lat[op] ??= []).push(w.now() - t);
        return out;
      };
      const sign = `S-${r}`;
      for (let i = 0; i < 5; i++) {
        check((await timed("claim", { sign, person: "a" })).ok === true, "claim");
        check((await timed("claim", { sign, person: "b" })).ok === false, "claim taken");
        await w.sleep(1500);
        check((await timed("lookup", { sign })).person === "a", "lookup a");
        check((await timed("release", { sign, person: "b" })).ok === false, "release other");
        check((await timed("release", { sign, person: "a" })).ok === true, "release");
        await w.sleep(1500);
        check((await timed("lookup", { sign })).person === null, "lookup null");
      }
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
      console.log(r, Object.fromEntries(Object.entries(lat).map(([k, v]) => [k, med(v)])));
    }
    await w.sleep(60_000);
    for (const r of REGIONS) await w.once(r, "lookup", { sign: "__proto__" });
  });
}

/** Many persons, few signs, faults and crashes. Checks the history of answers. */
async function chaos(seed: number, lose = 0.06, late = 0.05) {
  const w = await world(object, {}, seed);
  const signs = ["X", "Y", "__proto__"];
  // Per sign, what each person did, with times. A person makes one call at a time on a sign.
  type Ev = { op: string; sign: string; person: string; start: number; end: number; ok: boolean | undefined };
  const log: Ev[] = [];
  const reads: { sign: string; person: string | null; at: number }[] = [];
  let unanswered = 0;
  await w.run(async () => {
    w.faults = { lose, late };
    const one = async (i: number) => {
      const person = `p${i}`;
      const region = REGIONS[i % 3] as Region;
      for (let n = 0; n < 25; n++) {
        const sign = signs[Math.floor(w.rand() * signs.length)]!;
        const act = async (op: string) => {
          const key = w.newKey();
          const ev: Ev = { op, sign, person, start: w.now(), end: Infinity, ok: undefined };
          log.push(ev);
          try {
            const a = await w.call(region, op, { sign, person }, { key });
            ev.ok = a.ok;
            ev.end = w.now();
            if (w.rand() < 0.2) {
              const b = await w.call(region, op, { sign, person }, { key, again: true }).catch(() => null);
              if (b) check(b.ok === a.ok, `seed ${seed}: repeat of ${op} changed answer`);
            }
          } catch { unanswered++; }
          return ev;
        };
        await act("claim");
        try { const r = await w.once(region, "lookup", { sign }); reads.push({ sign, person: r.person, at: w.now() }); } catch {}
        await w.sleep(w.rand() * 800);
        await act("release");
        await w.sleep(w.rand() * 500);
      }
    };
    const chaosMonkey = (async () => {
      for (let i = 0; i < 6; i++) { await w.sleep(3000 + w.rand() * 4000); w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000); }
    })();
    await Promise.all([...Array.from({ length: 9 }, (_, i) => one(i)), chaosMonkey]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20_000);
    // Calm: every region agrees, and a free sign can be claimed from any region.
    for (const sign of signs) {
      const seen = await Promise.all(REGIONS.map((r) => w.once(r, "lookup", { sign })));
      check(new Set(seen.map((x) => x.person)).size === 1, `seed ${seed}: regions differ on ${sign}`);
      const holder = seen[0]!.person;
      if (holder !== null) check((await w.call("eu", "release", { sign, person: holder })).ok, `seed ${seed}: holder release`);
      for (const r of REGIONS) {
        check((await w.call(r, "claim", { sign, person: "z" })).ok, `seed ${seed}: claim free from ${r}`);
        check((await w.call(r, "release", { sign, person: "z" })).ok, `seed ${seed}: release from ${r}`);
      }
    }
  });
  // Invariants on the history. Each successful claim is held from its answer until the holder starts a release.
  for (const c of log) {
    if (c.op !== "claim" || c.ok !== true) continue;
    const rel = log.find((e) => e.op === "release" && e.sign === c.sign && e.person === c.person && e.start >= c.end);
    const until = rel ? rel.start : Infinity;
    for (const d of log) {
      if (d.op === "claim" && d.sign === c.sign && d.person !== c.person && d.ok === true && d.start > c.end && d.end < until)
        bad.push(`seed ${seed}: two holders of ${c.sign}: ${c.person} and ${d.person}`);
    }
    // The first release after a claim that was answered ok must succeed.
    if (rel && rel.ok === false) bad.push(`seed ${seed}: claim of ${c.sign} by ${c.person} did not stay`);
  }
  // Reads: no older than 5 s.
  for (const r of reads) {
    const from = r.at - 5000;
    for (const c of log) {
      if (c.op !== "claim" || c.ok !== true || c.sign !== r.sign || c.end > from) continue;
      const rel = log.find((e) => e.op === "release" && e.sign === c.sign && e.person === c.person && e.start >= c.end);
      if ((!rel || rel.start > r.at) && r.person !== c.person) bad.push(`seed ${seed}: stale read of ${r.sign}: ${r.person}, held by ${c.person}`);
    }
    if (r.person !== null) {
      const had = log.some((c) => c.op === "claim" && c.sign === r.sign && c.person === r.person && c.start <= r.at && c.ok !== false &&
        !log.some((e) => e.op === "release" && e.sign === c.sign && e.person === c.person && e.ok === true && e.start >= c.end && e.end < from));
      if (!had) bad.push(`seed ${seed}: read of ${r.sign} shows ${r.person}, who did not hold it`);
    }
  }
  console.log("seed", seed, "calls", log.length, "ok claims", log.filter((e) => e.op === "claim" && e.ok).length, "unanswered", unanswered, "reads", reads.length);
}

async function regionDown() {
  for (const down of REGIONS) {
    const w = await world(object, {}, 7);
    await w.run(async () => {
      await w.sleep(3000);
      w.crash(down, 12_000);
      await w.sleep(7000);
      const out: string[] = [];
      for (const r of REGIONS) {
        if (r === down) continue;
        for (const [op, o] of [["lookup", {}], ["claim", { key: w.newKey(), first: true }]] as const) {
          try { await w.once(r, op, { sign: "D-" + r, person: "a" }, o); out.push(`${r} ${op} ok`); }
          catch (e) { out.push(`${r} ${op} fail`); }
        }
      }
      console.log("down", down, out.join(", "));
      await w.sleep(20_000);
      for (const r of REGIONS) await w.once(r, "lookup", { sign: "D" });
    });
  }
}

await regionDown();
await basic();
for (let seed = 1; seed <= 20; seed++) await chaos(seed);
for (let seed = 100; seed < 112; seed++) await chaos(seed, 0.2, 0.3);
console.log(bad.length ? bad.slice(0, 20) : "ALL OK", bad.length);
