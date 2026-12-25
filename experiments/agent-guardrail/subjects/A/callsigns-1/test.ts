import { world } from "@kit/plain";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

const check = (c: unknown, m: string) => { if (!c) throw new Error(m); };

async function calm() {
  const w = await world(object, {}, 1);
  await w.run(async () => {
    await w.sleep(2000);
    const times: Record<string, number[]> = {};
    for (let i = 0; i < 20; i++) {
      for (const r of REGIONS) {
        const t = async (name: string, f: Promise<any>) => {
          const s = w.now(), v = await f;
          (times[`${r} ${name}`] ??= []).push(w.now() - s);
          return v;
        };
        const sign = `${r}-${i}`;
        check((await t("claim", w.call(r, "claim", { sign, person: "a" }))).ok, "free claim");
        check((await t("claim", w.call(r, "claim", { sign, person: "a" }))).ok, "own claim");
        check(!(await t("claim", w.call(r, "claim", { sign, person: "b" }))).ok, "taken");
        await t("lookup", w.call(r, "lookup", { sign }, { read: true }));
        check(!(await w.call(r, "release", { sign, person: "b" })).ok, "not yours");
        if (i % 2) check((await t("release", w.call(r, "release", { sign, person: "a" }))).ok, "release");
      }
    }
    await w.sleep(1500);
    for (const r of REGIONS) for (const q of REGIONS) for (let i = 0; i < 20; i++) {
      const got = (await w.call(r, "lookup", { sign: `${q}-${i}` }, { read: true })).person;
      check(got === (i % 2 ? null : "a"), `lookup ${r} ${q}-${i} ${got}`);
    }
    for (const [k, v] of Object.entries(times)) console.log(k, v.sort((a, b) => a - b)[v.length >> 1]!.toFixed(1));
  });
}

/** Random calls with faults. Checked for linearizability per sign; reads for the 5 s bound. */
async function chaos(seed: number) {
  const w = await world(object, {}, seed);
  interface H { op: string; sign: string; person: string; ok?: boolean; start: number; end: number; reg: Region; key: string }
  const hist: H[] = [];
  const reads: { sign: string; got: string | null; at: number; start: number }[] = [];
  const signs = ["A", "B", "__proto__"], people = ["p", "q", "r"];
  const pick = <T>(a: readonly T[]) => a[Math.floor(w.rand() * a.length)]!;
  await w.run(async () => {
    w.faults = { lose: 0.1, late: 0.08 };
    let stop = false;
    const crasher = (async () => {
      while (!stop) {
        await w.sleep(1000 + w.rand() * 4000);
        w.crash(pick(REGIONS), 1000 + w.rand() * 1000);
      }
    })();
    const actor = async () => {
      for (let i = 0; i < 25; i++) {
        const reg = pick(REGIONS), sign = pick(signs);
        if (w.rand() < 0.3) {
          const start = w.now();
          try { const x = await w.once(reg, "lookup", { sign }); reads.push({ sign, got: x.person, start, at: w.now() }); } catch {}
          continue;
        }
        const h: H = { op: pick(["claim", "release"]), sign, person: pick(people), start: w.now(), end: Infinity, reg, key: w.newKey() };
        hist.push(h);
        try {
          h.ok = (await w.call(reg, h.op, { sign, person: h.person }, { key: h.key })).ok;
          h.end = w.now();
          if (w.rand() < 0.3) {
            await w.sleep(w.rand() * 3000);
            let again;
            try { again = await w.call(reg, h.op, { sign, person: h.person }, { key: h.key, again: true }); } catch {}
            if (again) check(again.ok === h.ok, `seed ${seed}: repeat differs`);
          }
        } catch (e) { if (String(e).includes("repeat differs")) throw e; }
        await w.sleep(w.rand() * 500);
      }
    };
    await Promise.all(Array.from({ length: 8 }, actor));
    stop = true;
    await crasher;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    for (const sign of signs) {
      const seen = await Promise.all(REGIONS.map(async (r) => (await w.call(r, "lookup", { sign }, { read: true })).person));
      check(new Set(seen).size === 1, `seed ${seed}: copies differ ${seen}`);
      reads.push({ sign, got: seen[0]!, start: w.now(), at: w.now() });
      const fresh = w.newKey();
      if (seen[0] === null) check((await w.call("asia", "claim", { sign, person: "z" }, { key: fresh })).ok, "free sign not claimable");
      else check(!(await w.call("asia", "claim", { sign, person: "z" }, { key: fresh })).ok, "held sign claimed");
    }
  });
  // Linearizability: is there an order of the writes that gives every answer, with reads within 5 s?
  for (const sign of signs) {
    const ops = hist.filter((h) => h.sign === sign);
    const rs = reads.filter((r) => r.sign === sign);
    const seen = new Set<string>();
    const dfs = (done: bigint, holder: string | null): boolean => {
      const id = `${done}:${holder}`;
      if (seen.has(id)) return false;
      seen.add(id);
      let minEnd = Infinity;
      ops.forEach((o, i) => { if (!(done >> BigInt(i) & 1n)) minEnd = Math.min(minEnd, o.end); });
      if (minEnd === Infinity) return true;
      return ops.some((o, i) => {
        if (done >> BigInt(i) & 1n || o.start > minEnd) return false;
        const ok = o.op === "claim" ? holder === null || holder === o.person : holder === o.person;
        if (o.ok !== undefined && o.ok !== ok) return false;
        return dfs(done | 1n << BigInt(i), !ok ? holder : o.op === "claim" ? o.person : null);
      });
    };
    check(dfs(0n, null), `seed ${seed}: sign ${sign} not linearizable (${ops.length} writes)`);
    // A read must not show a holder that nobody could have been in the last 5 s.
    for (const r of rs) if (r.got !== null) {
      const claimed = ops.some((o) => o.op === "claim" && o.person === r.got && o.ok !== false && o.start <= r.at);
      const gone = ops.filter((o) => o.op === "release" && o.person === r.got && o.ok && o.end < r.start - 5000);
      const later = gone.some((g) => !ops.some((o) => o.op === "claim" && o.person === r.got && o.ok !== false && o.end > g.start));
      check(claimed && !later, `seed ${seed}: stale read of ${sign}: ${r.got}`);
    }
  }
  return { writes: hist.length, answered: hist.filter((h) => h.ok !== undefined).length, reads: reads.length };
}

await calm();
const N = Number(process.env.SEEDS ?? 40);
const total = { writes: 0, answered: 0, reads: 0 };
for (let s = 1; s <= N; s++) {
  const r = await chaos(s);
  total.writes += r.writes; total.answered += r.answered; total.reads += r.reads;
}
console.log("chaos ok", N, total);
