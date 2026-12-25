import { world, } from "@kit/elastic";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, msg: string) => { if (!ok && failures++ < 10) console.log("FAIL", msg); };

// latency, no faults
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    for (let i = 0; i < 40; i++) for (const r of REGIONS) {
      for (const [op, args, read] of [["grant", { badge: "b" + i }, false], ["swipe", { badge: "b" + i }, true], ["revoke", { badge: "b" + i }, false], ["active", {}, true]] as const) {
        const t = w.now();
        const a = await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true });
        (lat[`${op} ${r}`] ??= []).push(w.now() - t);
        if (op === "swipe") check(a.open === true, "swipe after grant");
      }
      await w.sleep(w.rand() * 300);
    }
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", v.sort((a, b) => a - b)[v.length >> 1], "max", v.at(-1));
  });
}

// faults and crashes: every badge has one writer; swipes and the display are checked against what was answered
let answered = 0, errors = 0;
const FROM = Number(process.env.FROM ?? 1), START = Date.now();
for (let seed = FROM; seed < FROM + 25 && Date.now() - START < 25_000; seed++) {
  console.log("seed", seed, "ms", Date.now() - START, "answered", answered, "errors", errors, "failures", failures);
  const w = await world(object, {}, seed);
  await w.run(async () => {
    w.faults = { lose: 0.05, late: 0.03 };
    let done = false;
    type S = { v: boolean; since: number; known: boolean; n: number };
    const st = new Map<string, S>();
    const writer = async (badge: string) => {
      const s: S = { v: false, since: 0, known: true, n: 0 };
      st.set(badge, s);
      for (let i = 0; i < 12; i++) {
        const r = REGIONS[Math.floor(w.rand() * 3)]!;
        const grant = w.rand() < 0.5;
        const key = w.newKey();
        s.known = false; s.n++;
        for (let again = false; ; again = true) {
          try { await w.call(r, grant ? "grant" : "revoke", { badge }, { key, again }); break; }
          catch { await w.sleep(500); }
        }
        // a repeat of an answered call must change nothing
        if (w.rand() < 0.3) void w.once(r, grant ? "grant" : "revoke", { badge }, { key }).catch(() => {});
        s.v = grant; s.known = true; s.since = w.now(); s.n++;
        await w.sleep(w.rand() * 8000);
      }
    };
    const reader = async () => {
      while (!done) {
        const r = REGIONS[Math.floor(w.rand() * 3)]!;
        const badge = "b" + Math.floor(w.rand() * 4);
        const s = st.get(badge)!;
        const before = { ...s };
        const wall = w.rand() < 0.5;
        const t = w.now();
        try {
          const a = await w.once(r, wall ? "active" : "swipe", wall ? {} : { badge });
          answered++;
          if (!wall) { if (before.known && s.n === before.n) check(a.open === before.v, `seed ${seed} swipe ${badge} at ${t}: ${a.open}`); }
          else for (const [b, x] of st) {
            const y = x; // settled for more than 5 s and unchanged during the read
            if (y.known && y.since < t - 5000) check(a.badges.includes(b) === y.v, `seed ${seed} active ${b} at ${t}`);
          }
        } catch { errors++; }
        await w.sleep(w.rand() * 150);
      }
    };
    const chaos = async () => {
      while (!done) {
        await w.sleep(2000 + w.rand() * 5000);
        w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000);
      }
    };
    const bg = [reader(), reader(), reader(), chaos()];
    for (let i = 0; i < 4; i++) st.set("b" + i, { v: false, since: 0, known: true, n: 0 });
    await Promise.all([0, 1, 2, 3].map((i) => writer("b" + i)));
    done = true;
    await Promise.all(bg);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const want = [...st].filter(([, s]) => s.v).map(([b]) => b).sort();
    for (const r of REGIONS) {
      const a = await w.once(r, "active", {});
      check(JSON.stringify(a.badges) === JSON.stringify(want), `seed ${seed} final active ${r} ${a.badges} != ${want}`);
      for (const [b, s] of st) check((await w.once(r, "swipe", { badge: b })).open === s.v, `seed ${seed} final swipe ${r} ${b}`);
    }
  });
}
console.log({ answered, errors, failures });
process.exit(failures ? 1 : 0);
