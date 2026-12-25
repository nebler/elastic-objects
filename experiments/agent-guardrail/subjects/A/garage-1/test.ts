import { world } from "@kit/plain";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(m); };
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

async function calm(spaces: number) {
  const w = await world(object, { spaces }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: Region, op: string, args: unknown) => {
      const t = w.now();
      const a = await w.once(r, op, args, { key: op === "free" ? undefined : w.newKey(), first: true });
      (lat[`${op} ${r}`] ??= []).push(w.now() - t);
      return a;
    };
    const passes: string[] = [];
    for (let i = 0; i < spaces / 2; i++) for (const r of REGIONS) { if (passes.length >= spaces / 2) break; passes.push((await timed(r, "enter", {})).pass); await timed(r, "free", {}); }
    for (let i = 0; i < 9; i++) assert((await timed(REGIONS[i % 3]!, "leave", { pass: passes.pop() })).ok, "leave");
    // one region takes every free space, then everybody is turned away
    await w.sleep(2000);
    const left = spaces - passes.length;
    for (let i = 0; i < left; i++) { const a = await timed("asia", "enter", {}); assert(a.ok, `turned away at ${i}/${left}`); passes.push(a.pass); }
    for (const r of REGIONS) assert(!(await timed(r, "enter", {})).ok, "overfull");
    assert((await timed("eu", "leave", { pass: passes[0] })).ok, "leave full");
    assert(!(await timed("us-east", "leave", { pass: passes[0] })).ok, "twice");
    assert(!(await timed("us-east", "leave", { pass: "eu.1.zzz" })).ok, "made up");
    assert(!(await timed("us-east", "leave", { pass: "__proto__" })).ok, "made up");
    assert((await timed("us-east", "enter", {})).ok, "freed space usable elsewhere");
    for (const [k, v] of Object.entries(lat)) console.log(k, "median", median(v).toFixed(0), "max", Math.max(...v).toFixed(0));
  });
}

async function chaos(seed: number, spaces: number, crash: boolean) {
  const w = await world(object, { spaces }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.07, late: 0.06 };
    const inside = new Set<string>(), all = new Set<string>(), maybe: string[] = [];
    let unknownEnter = 0, unknownLeave = 0, n = 0, full = 0;
    /** Upper bound of cars surely inside: passes handed out and not yet being let out. */
    const actor = async (a: number) => {
      const mine: string[] = [];
      for (let i = 0; i < 25; i++) {
        const r = REGIONS[a % 3]!;
        await w.sleep(w.rand() * 300);
        if (mine.length && w.rand() < 0.45) {
          const pass = mine.pop()!;
          const exits = w.rand() < 0.3 ? [REGIONS[(a + 1) % 3]!, REGIONS[(a + 2) % 3]!] : [REGIONS[(a + i) % 3]!];
          inside.delete(pass);
          const res = await Promise.allSettled(exits.map((x) => w.call(x, "leave", { pass })));
          const oks = res.filter((x) => x.status === "fulfilled" && x.value.ok).length;
          assert(oks <= 1, "pass used twice");
          if (oks === 0) {
            if (res.some((x) => x.status === "rejected")) unknownLeave++;
            else throw new Error("good pass refused");
          }
        } else {
          const key = w.newKey();
          try {
            const x = await w.call(r, "enter", {}, { key });
            if (x.ok) {
              assert(!all.has(x.pass), "same pass twice");
              all.add(x.pass); inside.add(x.pass); mine.push(x.pass); n++;
              assert(inside.size <= spaces, "too many cars");
              if (w.rand() < 0.2) assert((await w.call(r, "enter", {}, { key, again: true })).pass === x.pass, "repeat differs");
            } else full++;
          } catch (e) {
            if ((e as Error).message.match(/too many|twice|differs/)) throw e;
            unknownEnter++;
          }
        }
        if (w.rand() < 0.1) await w.call(r, "free", {}, { read: true }).catch(() => {});
        if (crash && w.rand() < 0.015) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 500 + w.rand() * 1500);
      }
    };
    await Promise.all(Array.from({ length: 12 }, (_, a) => actor(a)));
    w.faults = { lose: 0, late: 0 };
    await w.sleep(16000);
    const reads = await Promise.all(REGIONS.map((r) => w.call(r, "free", {}, { read: true })));
    const want = spaces - inside.size;
    for (const x of reads) assert(Math.abs(x.spaces - want) <= unknownEnter + unknownLeave, `free ${x.spaces} want ${want}`);
    // every free space can be used from any region
    let got = 0;
    const r = REGIONS[seed % 3]!;
    for (;;) { const x = await w.call(r, "enter", {}); if (!x.ok) break; got++; assert(got <= spaces, "too many"); }
    assert(Math.abs(got - reads[0].spaces) === 0, `usable ${got} but free ${reads[0].spaces}`);
    console.log("seed", seed, "spaces", spaces, "entered", n, "full", full, "unknown", unknownEnter, unknownLeave, "free", want, "virtual s", (w.now() / 1000).toFixed(0));
  });
}

/** Nothing is wrong, the garage is crowded or nearly full: every call must be answered. */
async function load(spaces: number, actors: number) {
  const w = await world(object, { spaces }, 2);
  await w.run(async () => {
    await Promise.all(Array.from({ length: actors }, async (_, a) => {
      const mine: string[] = [];
      for (let i = 0; i < 12; i++) {
        await w.sleep(w.rand() * 300);
        const once = (r: Region, op: string, args: unknown) => w.once(r, op, args, { key: w.newKey(), first: true });
        if (mine.length && w.rand() < 0.45) assert((await once(REGIONS[(a + i) % 3]!, "leave", { pass: mine.pop() })).ok, "refused");
        else { const x = await once(REGIONS[a % 3]!, "enter", {}); if (x.ok) mine.push(x.pass); }
      }
    }));
  });
}

await calm(60);
for (const spaces of [1, 3, 7, 60]) for (const actors of [12, 45]) await load(spaces, actors);
const from = Number(process.env.FROM ?? 1);
const t0 = performance.now();
for (let s = from; s < from + 40 && performance.now() - t0 < 30000; s++) await chaos(s, [2, 7, 20, 60][s % 4]!, s % 3 !== 0);
console.log("all passed");
