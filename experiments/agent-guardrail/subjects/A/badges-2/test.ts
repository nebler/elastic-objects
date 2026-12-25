import { world } from "@kit/plain";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

interface W { badge: string; open: boolean; start: number; end: number }
let bad = 0;
const fail = (s: string) => { if (bad++ < 10) console.log("FAIL", s); };

/** Could the badge have had value `v` at some moment in [from, to]? */
function possible(ws: W[], badge: string, v: boolean, from: number, to: number) {
  const mine = ws.filter((w) => w.badge === badge);
  const over = (w: W) => mine.some((x) => x !== w && x.start > w.end && x.end < from);
  if (!v && !mine.some((w) => w.end < from)) return true;
  return mine.some((w) => w.open === v && w.start <= to && !over(w));
}

async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  const ws: W[] = [];
  const badges = ["a", "b", "c"];
  let reads = 0, failedReads = 0;
  await w.run(async () => {
    w.faults = { lose: seed % 2 ? 0.05 : 0.25, late: seed % 2 ? 0.03 : 0.15 };
    let stop = false;
    const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
    const writer = async () => {
      for (let i = 0; i < 25; i++) {
        const rec = { badge: pick(badges), open: w.rand() < 0.5, start: w.now(), end: Infinity };
        ws.push(rec);
        const region = pick(REGIONS), key = w.newKey(), op = rec.open ? "grant" : "revoke";
        try {
          await w.call(region, op, { badge: rec.badge }, { key });
          rec.end = w.now();
          if (w.rand() < 0.3) void w.sleep(w.rand() * 3000).then(() => w.once(region, op, { badge: rec.badge }, { key })).catch(() => {});
        } catch {}
        await w.sleep(w.rand() * 600);
      }
    };
    const reader = async () => {
      while (!stop) {
        const region = pick(REGIONS), start = w.now();
        try {
          if (w.rand() < 0.6) {
            const badge = pick(badges);
            const r = await w.once(region, "swipe", { badge });
            reads++;
            if (!possible(ws, badge, r.open, start, w.now())) fail(`seed ${seed} swipe ${region} ${badge} ${r.open} @${start}`);
          } else {
            const r = await w.once(region, "active", {});
            reads++;
            for (const badge of badges)
              if (!possible(ws, badge, r.badges.includes(badge), start - 5000, w.now())) fail(`seed ${seed} active ${region} ${badge} @${start}`);
          }
        } catch { failedReads++; }
        await w.sleep(w.rand() * 200);
      }
    };
    const crasher = async () => {
      while (!stop) { await w.sleep(1000 + w.rand() * 3000); w.crash(pick(REGIONS), 1000 + w.rand() * 1000); }
    };
    void crasher();
    const rs = [reader(), reader(), reader()];
    await Promise.all([writer(), writer(), writer()]);
    stop = true;
    await Promise.all(rs);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const views = [];
    for (const r of REGIONS) {
      views.push(JSON.stringify((await w.call(r, "active", {}, { read: true })).badges));
      for (const badge of badges) {
        const s = (await w.call(r, "swipe", { badge }, { read: true })).open;
        if (s !== views.at(-1)!.includes(badge)) fail(`seed ${seed} calm ${r} ${badge}`);
      }
    }
    if (new Set(views).size !== 1) fail(`seed ${seed} diverged ${views}`);
  });
  return { reads, failedReads, done: ws.filter((x) => x.end < Infinity).length, writes: ws.length };
}

/** No faults: every call is answered at the first try; print median latencies. */
async function latency() {
  const w = await world(object, {}, 7);
  await w.run(async () => {
    for (const region of REGIONS) {
      const times: Record<string, number[]> = {};
      for (let i = 0; i < 40; i++) {
        for (const [op, args, key] of [["grant", { badge: "x" }, w.newKey()], ["swipe", { badge: "x" }], ["active", {}], ["revoke", { badge: "x" }, w.newKey()], ["swipe", { badge: "x" }]] as const) {
          const t = w.now();
          const r = await w.once(region, op, args, { key, first: !!key });
          (times[op] ??= []).push(w.now() - t);
          if (op === "swipe" && typeof r.open !== "boolean") fail("shape");
        }
      }
      console.log(region, Object.entries(times).map(([o, a]) => `${o} ${a.sort((x, y) => x - y)[a.length >> 1]!.toFixed(0)}`).join(", "));
    }
  });
}

await latency();
const total = { reads: 0, failedReads: 0, done: 0, writes: 0 };
const t0 = performance.now();
let seed = 1;
for (; seed <= 60 && performance.now() - t0 < 35000; seed++) {
  const r = await chaos(seed);
  for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k];
}
console.log("seeds", seed - 1, total, "failures", bad);
process.exit(bad ? 1 : 0);
