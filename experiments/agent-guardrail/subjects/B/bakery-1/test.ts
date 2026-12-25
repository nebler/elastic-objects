import { world } from "@kit/elastic";
import type { Faults } from "@kit/world";
import { object } from "./object.js";

const REG = ["us-east", "eu", "asia"] as const;
let bad = 0;
const check = (c: boolean, m: string) => {
  if (!c) { bad++; console.log("FAIL", m); }
};
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

/** Plenty: latency in every region, no refusals. */
async function latency() {
  const w = await world(object, { flour: 600000, eggs: 9000 }, 1);
  await w.run(async () => {
    const t: Record<string, number[]> = {};
    const timed = async (r: (typeof REG)[number], op: string, args: unknown, read = false) => {
      const s = w.now();
      const out = await w.call(r, op, args, { read });
      (t[`${op} ${r}`] ??= []).push(w.now() - s);
      return out;
    };
    for (let i = 0; i < 60; i++) {
      await Promise.all(REG.map(async (r) => {
        check((await timed(r, "bake", { flour: 175, eggs: 3 })).ok, "refused with plenty");
        await timed(r, "pantry", {}, true);
        if (i % 6 === 0) await timed(r, "deliver", { flour: 100, eggs: 1 });
      }));
      await w.sleep(100);
    }
    for (const k in t) console.log(k, "median", median(t[k]!));
  });
}

/** Random calls, repeats and faults; then the books must balance and the pantry can be emptied. */
async function chaos(seed: number, faults: Faults, start: { flour: number; eggs: number }, emptyFrom: (typeof REG)[number]) {
  const w = await world(object, start, seed);
  await w.run(async () => {
    let flour = start.flour, eggs = start.eggs, unknown = 0;
    let sentF = start.flour, sentE = start.eggs, soldF = 0, soldE = 0;
    const one = async () => {
      const r = REG[Math.floor(w.rand() * 3)]!;
      const deliver = w.rand() < 0.12;
      const args = deliver
        ? { flour: Math.floor(w.rand() * 2000), eggs: Math.floor(w.rand() * 30) }
        : { flour: 50 + Math.floor(w.rand() * 251), eggs: 1 + Math.floor(w.rand() * 4) };
      const op = deliver ? "deliver" : "bake";
      const key = w.newKey();
      // A delivery counts from when it is sent: bakes may use it before its answer is back.
      if (deliver) { sentF += args.flour; sentE += args.eggs; }
      try {
        const out = await w.call(r, op, args, { key });
        if (out.ok) {
          const sign = deliver ? 1 : -1;
          flour += sign * args.flour;
          eggs += sign * args.eggs;
          if (!deliver) { soldF += args.flour; soldE += args.eggs; }
        }
        check(soldF <= sentF && soldE <= sentE, `seed ${seed}: overpromised ${flour} ${eggs}`);
        if (w.rand() < 0.15) {
          try {
            const again = await w.call(r, op, args, { key, again: true });
            check(again.ok === out.ok, `seed ${seed}: repeat changed answer`);
          } catch {}
        }
      } catch { unknown++; }
    };
    w.faults = faults;
    const all: Promise<void>[] = [];
    for (let i = 0; i < 400; i++) {
      all.push(one());
      if (faults.lose > 0 && (i === 120 || i === 260)) w.crash(REG[Math.floor(w.rand() * 3)]!, 1500);
      await w.sleep(w.rand() * 40);
    }
    await Promise.all(all);
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const seen = await Promise.all(REG.map((r) => w.call(r, "pantry", {}, { read: true })));
    for (const p of seen) {
      check(p.flour >= 0 && p.eggs >= 0, `seed ${seed}: negative ${p.flour} ${p.eggs}`);
      check(p.flour === seen[0]!.flour && p.eggs === seen[0]!.eggs, `seed ${seed}: regions differ`);
      if (!unknown) check(p.flour === flour && p.eggs === eggs, `seed ${seed}: pantry ${p.flour},${p.eggs} expected ${flour},${eggs}`);
    }
    // Everything left can be used up from one region.
    let { flour: f, eggs: e } = seen[0]!;
    while (f > 0 && e > 0) {
      const args = { flour: Math.min(f, 300), eggs: Math.min(e, 4) };
      const out = await w.call(emptyFrom, "bake", args);
      check(out.ok, `seed ${seed}: refused ${JSON.stringify(args)} of ${f},${e} in ${emptyFrom}`);
      if (!out.ok) break;
      f -= args.flour;
      e -= args.eggs;
    }
    check(!(await w.call(emptyFrom, "bake", { flour: f || 1, eggs: e || 1 })).ok, `seed ${seed}: sold from empty`);
    await w.sleep(6000);
    const end = await w.call("eu", "pantry", {}, { read: true });
    check(end.flour === f && end.eggs === e, `seed ${seed}: end ${end.flour},${end.eggs} expected ${f},${e}`);
    console.log("seed", seed, "lose", faults.lose, "unknown", unknown, "left", f, e);
  });
}

/** Delivery into an empty pantry can be baked at once elsewhere; balances through a crash of each region. */
async function restock() {
  const w = await world(object, { flour: 300, eggs: 4 }, 7);
  await w.run(async () => {
    for (let i = 0; i < 12; i++) {
      const from = REG[i % 3]!, to = REG[(i + 1) % 3]!;
      while ((await w.call(to, "bake", { flour: 300, eggs: 4 })).ok);
      await w.call(from, "deliver", { flour: 600, eggs: 8 });
      await w.sleep(150);
      check((await w.call(to, "bake", { flour: 300, eggs: 4 })).ok, `restock ${i}: refused in ${to} after delivery`);
      if (i % 4 === 3) w.crash(from, 1000);
      await w.sleep(2000);
    }
  });
}

await restock();
await latency();
const t0 = Date.now();
for (let seed = 1; seed <= 24 && Date.now() - t0 < 35000; seed++) {
  const faults = seed % 3 === 0 ? { lose: 0, late: 0 } : { lose: 0.04, late: 0.03 };
  const start = seed % 2 ? { flour: 60000, eggs: 900 } : seed % 4 ? { flour: 12000, eggs: 900 } : { flour: 60000, eggs: 200 };
  await chaos(seed, faults, start, REG[seed % 3]!);
}
console.log(bad ? `${bad} FAILURES` : "all ok");
