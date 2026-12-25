import { world, } from "@kit/elastic";
import { REGIONS, type Region, type World } from "@kit/world";
import { object } from "./object.js";

const BADGES = ["a", "b", "c", "__proto__"];
const median = (x: number[]) => x.sort((a, b) => a - b)[x.length >> 1]!;

async function latency() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    const t: Record<string, number[]> = {};
    let failed = 0;
    const timed = async (r: Region, op: string, args: unknown, read = false) => {
      const t0 = w.now();
      try { await w.once(r, op, args, read ? {} : { key: w.newKey(), first: true }); } catch { failed++; }
      (t[`${op} ${r}`] ??= []).push(w.now() - t0);
    };
    for (let i = 0; i < 60; i++) {
      for (const r of REGIONS) {
        await timed(r, "grant", { badge: "a" });
        await timed(r, "swipe", { badge: "a" }, true);
        await timed(r, "active", {}, true);
        await timed(r, "revoke", { badge: "a" });
      }
      await w.sleep((i % 7) * 317);
    }
    for (const [k, v] of Object.entries(t)) console.log(k, "median", median(v), "max", Math.max(...v));
    console.log("failed with nothing wrong:", failed);
  });
}

/**
 * Checker. Each write is an interval (start, first answer). A swipe or active
 * answer is wrong if every write that could have been last says otherwise.
 */
type Write = { open: boolean; start: number; end: number };
function wrong(ws: Write[], open: boolean, from: number, to: number): boolean {
  // the last write may be any that started before `to` and was not wholly followed by another one that ended before `from`
  const may = ws.filter((w) => w.start <= to && !ws.some((v) => v.start > w.end && v.end < from));
  const initial = !ws.some((v) => v.end < from);
  return !(may.some((w) => w.open === open) || (initial && !open));
}

async function chaos(seed: number) {
  const w: World = await world(object, {}, seed);
  const writes = new Map<string, Write[]>(BADGES.map((b) => [b, []]));
  const bad: string[] = [];
  let answered = 0, refused = 0;
  const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
  await w.run(async () => {
    w.faults = { lose: 0.05, late: 0.03 };
    const repeats: Promise<unknown>[] = [];
    const client = async (region: Region) => {
      for (let i = 0; i < 40; i++) {
        const badge = pick(BADGES), x = w.rand(), t0 = w.now();
        try {
          if (x < 0.3) {
            const op = x < 0.15 ? "grant" : "revoke", key = w.newKey();
            const rec: Write = { open: op === "grant", start: t0, end: Infinity };
            writes.get(badge)!.push(rec);
            await w.call(region, op, { badge }, { key });
            rec.end = w.now();
            if (w.rand() < 0.2) repeats.push(w.sleep(w.rand() * 4000).then(() => w.call(region, op, { badge }, { key, again: true })).catch(() => {}));
          } else if (x < 0.75) {
            const r = await w.once(region, "swipe", { badge });
            if (wrong(writes.get(badge)!, r.open, t0, w.now())) bad.push(`seed ${seed} swipe ${badge} ${r.open} at ${t0}`);
          } else {
            const r = await w.once(region, "active", {});
            for (const b of BADGES) if (wrong(writes.get(b)!, r.badges.includes(b), t0 - 5000, w.now())) bad.push(`seed ${seed} active ${b} at ${t0}`);
          }
          answered++;
        } catch { refused++; }
        await w.sleep(w.rand() * 300);
      }
    };
    const chaosMonkey = async () => {
      for (let i = 0; i < 6; i++) { await w.sleep(w.rand() * 3000); w.crash(pick(REGIONS), 1000 + w.rand() * 1000); }
    };
    await Promise.all([...REGIONS, ...REGIONS].map(client).concat(chaosMonkey()));
    await Promise.all(repeats);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const lists = await Promise.all(REGIONS.map((r) => w.call(r, "active", {}, { read: true })));
    for (const b of BADGES) {
      const { open } = await w.call("eu", "swipe", { badge: b }, { read: true });
      for (const l of lists) if (l.badges.includes(b) !== open) bad.push(`seed ${seed} not converged ${b}`);
    }
  });
  return { bad, answered, refused };
}

await latency();
const FIRST = Number(process.env.FROM ?? 1);
let bad: string[] = [], answered = 0, refused = 0;
for (let seed = FIRST; seed < FIRST + 15; seed++) {
  const r = await chaos(seed);
  bad.push(...r.bad); answered += r.answered; refused += r.refused;
}
console.log({ answered, refused, wrong: bad.length }, bad.slice(0, 8));
if (bad.length) process.exit(1);
