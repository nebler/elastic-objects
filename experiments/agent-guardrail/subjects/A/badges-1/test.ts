import { world } from "@kit/plain";
import { REGIONS } from "@kit/world";
import { object } from "./object.js";

let bad = 0;
const fail = (s: string) => { if (bad++ < 10) console.log("FAIL", s); };

// latency, no faults
{
  const w = await world(object, {}, 1);
  await w.run(async () => {
    await w.sleep(2000);
    for (const r of REGIONS) {
      const times: Record<string, number[]> = {};
      for (let i = 0; i < 21; i++)
        for (const op of ["grant", "swipe", "active", "revoke"]) {
          const t = w.now();
          await w.call(r, op, op === "active" ? {} : { badge: "b" }, { read: op === "swipe" || op === "active" });
          (times[op] ??= []).push(w.now() - t);
        }
      console.log(r, Object.entries(times).map(([k, v]) => `${k}=${v.sort((a, b) => a - b)[10]!.toFixed(0)}`).join(" "));
    }
  });
}

// random runs with loss, lateness, crashes and repeats
let done = 0, failed = 0;
for (let seed = 1; seed <= 40; seed++) {
  const w = await world(object, {}, seed);
  // every op with its interval; an unanswered write stays open for ever
  const writes: { badge: string; open: boolean; from: number; to: number }[] = [];
  const swipes: { badge: string; open: boolean; from: number; to: number }[] = [];
  const lists: { badges: string[]; from: number; to: number }[] = [];
  const badges = ["a", "b", "__proto__"];
  const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.08 };
    let running = true;
    const chaos = (async () => { while (running) { await w.sleep(1500 + w.rand() * 2000); w.crash(pick(REGIONS), 500 + w.rand() * 1500); } })();
    const writer = async () => {
      for (let i = 0; i < 15; i++) {
        const badge = pick(badges), open = w.rand() < 0.5, region = pick(REGIONS), key = w.newKey(), op = open ? "grant" : "revoke";
        const rec = { badge, open, from: w.now(), to: Infinity };
        writes.push(rec);
        try {
          await w.call(region, op, { badge }, { key }); rec.to = w.now(); done++;
          if (w.rand() < 0.3) void w.sleep(w.rand() * 4000).then(() => w.call(region, op, { badge }, { key, again: true })).catch(() => {});
        } catch { failed++; }
        await w.sleep(w.rand() * 500);
      }
    };
    const reader = async () => {
      for (let i = 0; i < 60; i++) {
        const badge = pick(badges), region = pick(REGIONS), from = w.now();
        try {
          if (w.rand() < 0.7) { const r = await w.once(region, "swipe", { badge }); swipes.push({ badge, open: r.open, from, to: w.now() }); }
          else { const r = await w.once(region, "active", {}); lists.push({ badges: r.badges, from, to: w.now() }); }
        } catch {}
        await w.sleep(w.rand() * 300);
      }
    };
    await Promise.all([writer(), writer(), writer(), reader(), reader(), reader()]);
    running = false; await chaos;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const badge of badges) {
      const ans = await Promise.all(REGIONS.map((r) => w.call(r, "swipe", { badge }, { read: true })));
      const lst = await Promise.all(REGIONS.map((r) => w.call(r, "active", {}, { read: true })));
      for (let i = 0; i < 3; i++) {
        if (ans[i].open !== ans[0].open || lst[i].badges.includes(badge) !== ans[0].open) fail(`seed ${seed} regions disagree on ${badge}`);
      }
      swipes.push({ badge, open: ans[0].open, from: w.now(), to: w.now() });
    }
  });
  /** Can `badge` have been `open` at some moment in [a, b]? No write of the other kind may lie wholly between every supporting write and a. */
  const possible = (badge: string, open: boolean, a: number, b: number) => {
    const all = writes.filter((x) => x.badge === badge);
    const overwritten = (from: number, to: number) => all.some((y) => y.open !== open && y.from > to && y.to < a);
    if (!open && !all.some((y) => y.open && y.to < a)) return true;
    return all.some((x) => x.open === open && x.from < b && !overwritten(x.from, x.to));
  };
  for (const s of swipes) if (!possible(s.badge, s.open, s.from, s.to)) fail(`seed ${seed} swipe ${s.badge}=${s.open} at ${s.from}`);
  for (const l of lists) for (const badge of badges) {
    const open = l.badges.includes(badge);
    if (!possible(badge, open, l.from - 5000, l.to)) fail(`seed ${seed} list ${badge}=${open} at ${l.from}`);
  }
}
console.log({ done, failed, bad });
if (bad) process.exit(1);
