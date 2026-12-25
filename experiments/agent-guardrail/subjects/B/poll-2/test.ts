import { world } from "@kit/elastic";
type Region = "us-east" | "eu" | "asia";
import { object } from "./object.js";

const R: Region[] = ["us-east", "eu", "asia"];
const OPTS = ["a", "b", "c"];
let bad = 0;
const check = (c: unknown, m: string) => { if (!c) { bad++; if (bad < 20) console.log("FAIL", m); } };

async function calm() {
  const w = await world(object, { options: OPTS }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: any, o: any = {}) => {
      const t = w.now(); const v = await w.call(r, op, args, o);
      (lat[`${r} ${op}`] ??= []).push(w.now() - t); return v;
    };
    await w.sleep(2000);
    for (let i = 0; i < 30; i++) {
      const r = R[i % 3]!;
      check((await timed(r, "vote", { pupil: `p${i}`, option: OPTS[i % 3] })).accepted, `first vote ${i}`);
      await timed(r, "tally", {}, { read: true });
      await w.sleep(100);
    }
    await w.sleep(6000);
    for (const r of R) check((await timed(r, "tally", {}, { read: true })).counts.a === 10, "tally " + r);
    for (const r of R) await timed(r, "close", {});
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", v.sort((a, b) => a - b)[v.length >> 1], "max", v.at(-1));
  });
}

async function chaos(seed: number) {
  const w = await world(object, { options: OPTS }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    const accepted = new Map<string, string>(); const results: string[] = []; const unknown = new Set<string>();
    let closedAt = Infinity;
    const vote = async (i: number) => {
      await w.sleep(w.rand() * 12000);
      const pupil = `p${Math.floor(w.rand() * 30)}`, option = OPTS[Math.floor(w.rand() * 3)]!;
      const r = R[Math.floor(w.rand() * 3)]!, key = `v${i}`;
      try {
        const a = await w.call(r, "vote", { pupil, option }, { key });
        if (a.accepted) { check(!accepted.has(pupil), "two accepted " + pupil); accepted.set(pupil, option); }
        if (w.rand() < 0.3) {
          const b = await w.call(r, "vote", { pupil, option }, { key, again: true }).catch(() => undefined);
          if (b) check(b.accepted === a.accepted, "repeat differs " + key);
        }
      } catch { unknown.add(pupil); }
    };
    const close = async (r: Region, at: number) => {
      await w.sleep(at);
      try { results.push(JSON.stringify((await w.call(r, "close", {})).result)); closedAt = Math.min(closedAt, w.now()); } catch {}
    };
    const reader = async () => {
      for (let i = 0; i < 40; i++) {
        await w.sleep(400);
        const r = R[i % 3]!, t = w.now();
        try {
          const v = await w.call(r, "tally", {}, { read: true });
          if (t > closedAt + 5000) check(v.closed, "stale read after close " + seed);
        } catch {}
      }
    };
    const crasher = async () => { for (let i = 0; i < 4; i++) { await w.sleep(1000 + w.rand() * 4000); w.crash(R[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000); } };
    await Promise.all([...Array.from({ length: 80 }, (_, i) => vote(i)), close("eu", 6000 + w.rand() * 4000), close("asia", 8000), reader(), crasher()]);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const final = (await w.call("us-east", "close", {})).result as Record<string, number>;
    for (const r of results) check(r === JSON.stringify(final), "result changed " + seed);
    for (const o of OPTS) {
      const sure = [...accepted].filter(([, x]) => x === o).length;
      const total = final[o]!;
      check(total >= sure, `lost vote ${seed} ${o} ${total}<${sure}`);
      // beyond the confirmed ones only pupils whose call got no answer may be counted
      check(total - sure <= [...unknown].filter((p) => !accepted.has(p)).length, `extra vote ${seed} ${o}`);
    }
    for (const r of R) {
      const t = await w.call(r, "tally", {}, { read: true });
      check(t.closed && JSON.stringify(t.counts) === JSON.stringify(final), "final tally " + seed + r);
    }
    if (seed <= 3) console.log("seed", seed, "accepted", accepted.size, "unknown", unknown.size, "results", results.length, JSON.stringify(final));
  });
}

await calm();
const from = Number(process.env.FROM ?? 1), n = Number(process.env.N ?? 15);
for (let s = from; s < from + n; s++) await chaos(s);
console.log("failures", bad);
if (bad) process.exit(1);
