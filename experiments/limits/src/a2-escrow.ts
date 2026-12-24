/** Axis 2: escrow under scarcity. */
import { Pool, PoolX } from "./objects.js";
import { save, SEEDS, table } from "./util.js";
import { LimitWorld, UNIFORM, WEIGHTS, load, mean, pct, r1, type Sample } from "./world.js";

const won = (s: Sample) => (s.out.ok ? (((s.out.value as any).result ?? s.out.value).tokens as number[] | undefined) : undefined);
const said = (s: Sample) => s.out.ok && !won(s);
const pc = (a: number, b: number) => (b ? `${r1((100 * a) / b)}%` : "–");

/** Warm regional copies with reads, then sell. */
async function sale(o: {
  def?: any; units: number; rate: number; ms: number; seed: number; n?: number; weights?: any; warmWeights?: any; config?: any;
}) {
  const w = new LimitWorld(o.def ?? Pool, { seed: o.seed, config: o.config });
  return w.run(async () => {
    await w.client.reset({ units: o.units });
    await load(w, { ms: 2000, rate: 250, weights: o.warmWeights ?? UNIFORM, pick: () => ({ op: "sold" }) });
    let sold = 0;
    const marks: { end: number; sold: number; msgs: number; s: Sample }[] = [];
    const m0 = w.count("borrow", "release");
    const s = await load(w, {
      ms: o.ms, rate: o.rate, weights: o.weights, pick: (i) => ({ op: "buy", args: { user: `u${i}`, n: o.n ?? 1 } }),
      sink: (q) => {
        sold += won(q)?.length ?? 0;
        marks.push({ end: q.start + q.ms, sold, msgs: w.count("borrow", "release") - m0, s: q });
      },
    });
    const left = o.units - sold;
    const lastSale = Math.max(0, ...marks.filter((m) => won(m.s)).map((m) => m.end));
    // Told "sold out", yet somebody who asked *after* that answer still got one: no ordering of the sale explains it.
    const lastStart = Math.max(-1, ...marks.filter((m) => won(m.s)).map((m) => m.s.start));
    const wrong = marks.filter((m) => said(m.s) && m.end < lastStart);
    return { w, s, marks, sold, left, lastSale, wrong };
  });
}

export async function run() {
  // (a) phases of one sell-out
  const phases = [];
  for (const [name, def] of [["escrow", Pool], ["exclusive", PoolX]] as const) {
    const U = 5000;
    const runs = [];
    for (const seed of SEEDS) runs.push(await sale({ def, units: U, rate: 800, ms: 9000, seed }));
    for (const [label, lo, hi] of [[">10% left", 0, 0.9], ["10–1% left", 0.9, 0.99], ["last 1%", 0.99, 1], ["sold out", 1, 2]] as const) {
      const b = runs.flatMap((r) => r.marks.filter((m) => m.sold / U >= lo && m.sold / U < hi));
      const ms = b.map((m) => m.s.ms);
      const msgs = runs.map((r) => {
        const x = r.marks.filter((m) => m.sold / U >= lo && m.sold / U < hi);
        return x.length > 1 ? (x[x.length - 1]!.msgs - x[0]!.msgs) / x.length : NaN;
      }).filter(Number.isFinite);
      const w = runs.flatMap((r) => r.wrong).filter((m) => m.sold / U >= lo && m.sold / U < hi).length;
      phases.push({ method: name, phase: label, "buy p50 ms": r1(pct(ms, 0.5)), "p99 ms": r1(pct(ms, 0.99)), "leader msgs per buy": Math.round(mean(msgs) * 1000) / 1000, "wrong 'sold out'": pc(w, b.length) });
    }
  }
  table("(a) A 5,000-unit sale at 800 buys/s, by how much is left (3 seeds)", phases);

  // (b) inventory size, down to one seat
  const sizes = [];
  for (const units of [1, 2, 5, 20, 100, 1000, 5000])
    for (const [name, def] of [["escrow", Pool], ["exclusive", PoolX]] as const) {
      const rs = [];
      for (const seed of [...SEEDS, 4, 5]) rs.push(await sale({ def, units, rate: 800, ms: Math.max(2000, (units / 800) * 1400), seed }));
      const w = rs.flatMap((r) => r.s.filter((q) => won(q)).map((q) => q.ms));
      const all = rs.flatMap((r) => r.s.filter((q) => q.out.ok).map((q) => q.ms));
      sizes.push({
        units, method: name, "winner p50 ms": r1(pct(w, 0.5)), "winner p99 ms": r1(pct(w, 0.99)), "all buys p99 ms": r1(pct(all, 0.99)),
        "borrow+release per unit": name === "escrow" ? r1(mean(rs.map((r) => r.w.count("borrow", "release") / units))) : "–",
        "sell-out ms": Math.round(mean(rs.map((r) => r.lastSale))), "wrong 'sold out'": r1(mean(rs.map((r) => r.wrong.length))), unsold: r1(mean(rs.map((r) => r.left))),
      });
    }
  table("(b) Inventory size, 800 buys/s (5 seeds)", sizes);

  // (c) demand somewhere other than the shares
  const skew = [];
  for (const [label, warm, sell] of [
    ["demand where copies are", UNIFORM, WEIGHTS],
    ["all demand in asia, copies everywhere", UNIFORM, { asia: 1 }],
    ["all demand in asia, no copy there yet", { "us-east": 1 }, { asia: 1 }],
    ["demand flips eu → asia every 2 s", UNIFORM, (t: number) => (Math.floor(t / 2000) % 2 ? { asia: 1 } : { eu: 1 })],
  ] as const) {
    const rs = [];
    for (const seed of SEEDS) rs.push(await sale({ units: 3000, rate: 400, ms: 10_000, seed, warmWeights: warm, weights: sell }));
    const ms = rs.flatMap((r) => r.s.filter((q) => won(q)).map((q) => q.ms));
    skew.push({ case: label, "buy p50 ms": r1(pct(ms, 0.5)), "p99 ms": r1(pct(ms, 0.99)), "borrow+release per unit": Math.round(mean(rs.map((r) => r.w.count("borrow", "release") / 3000)) * 1000) / 1000, "wrong 'sold out'": r1(mean(rs.map((r) => r.wrong.length))), failed: pc(rs.reduce((a, r) => a + r.s.filter((q) => !q.out.ok).length, 0), rs.reduce((a, r) => a + r.s.length, 0)), "leader moves": r1(mean(rs.map((r) => r.w.events("leader_move").length))) });
  }
  table("(c) Skewed demand, 3,000 units at 400 buys/s", skew);

  // (d) orders for several units at once
  const party = [];
  for (const n of [1, 2, 4, 8, 16]) {
    const rs = [];
    for (const seed of [...SEEDS, 4, 5]) rs.push(await sale({ units: 480, rate: 200, ms: 10_000, seed, n }));
    const q = rs.flatMap((r) => r.s);
    party.push({ "units per order": n, "order p50 ms": r1(pct(q.filter((s) => won(s)).map((s) => s.ms), 0.5)), "p99 ms": r1(pct(q.filter((s) => won(s)).map((s) => s.ms), 0.99)), "wrong 'sold out'": pc(rs.reduce((a, r) => a + r.wrong.length, 0), q.length), "unsold of 480 (mean)": r1(mean(rs.map((r) => r.left))), "unsold (worst)": Math.max(...rs.map((r) => r.left)) });
  }
  table("(d) Orders for n units: 480 units, 200 orders/s for 10 s (5 seeds)", party);
  save("a2-escrow", { phases, sizes, skew, party });
}
