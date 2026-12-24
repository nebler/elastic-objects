/** Axis 4: partitions, lossy links, crashes, clock skew, slow regions. */
import { Pool, Mixed } from "./objects.js";
import { save, SEEDS, table } from "./util.js";
import { type LimitOptions, LimitWorld, REGIONS, UNIFORM, load, mean, pct, r1, type Sample } from "./world.js";

const tok = (s: Sample) => (s.out.ok ? ((s.out.value as any).tokens as number[] | undefined) : undefined);
const pc = (a: number, b: number) => (b ? `${r1((100 * a) / b)}%` : "–");
const okPct = (xs: Sample[]) => pc(xs.filter((s) => s.out.ok).length, xs.length);

/** Cut one region at t = 3 s for `cutMs`, with `units` to sell. */
export async function partition(o: { region: string; cutMs: number; rate: number; units: number; timeoutMs: number; clientsToo?: boolean; seed: number }) {
  const w = new LimitWorld(Pool, { seed: o.seed, timeoutMs: o.timeoutMs });
  return w.run(async () => {
    await w.client.reset({ units: o.units });
    await load(w, { ms: 2000, rate: 250, weights: UNIFORM, pick: () => ({ op: "sold" }) });
    let sold = 0;
    const inside: number[] = [];
    let atCut = 0, cutAt = 0, healAt = 0;
    // What the region holds: its spendable share plus returns that cannot get out.
    const share = () =>
      w.copies(o.region).reduce((s, c) => s + c.share().count + ((c as any).returning as { ranges: { units?: [number, number][] } }[]).reduce((x, r) => x + (r.ranges.units ?? []).reduce((y, [a, b]) => y + b - a, 0), 0), 0);
    const t0 = w.clock.now();
    const trace: { t: number; share: number; sold: number }[] = [];
    void (async () => {
      await w.clock.sleep(3000);
      atCut = share();
      cutAt = w.clock.now() - t0;
      w.cut.add(o.region);
      await w.clock.sleep(o.cutMs);
      w.cut.delete(o.region);
      healAt = w.clock.now() - t0;
    })();
    void (async () => {
      while (w.clock.now() - t0 < 3000 + o.cutMs + 6000) {
        trace.push({ t: w.clock.now() - t0, share: share(), sold });
        await w.clock.sleep(100);
      }
    })();
    const s = await load(w, {
      ms: 3000 + o.cutMs + 5000,
      rate: o.rate,
      weights: (t) => (o.clientsToo && t > 3000 && t < 3000 + o.cutMs ? { ...UNIFORM, [o.region]: 0 } : UNIFORM),
      pick: () => ({ op: "buy" }),
      sink: (q) => {
        const n = tok(q)?.length ?? 0;
        sold += n;
        if (n && q.region === o.region) inside.push(q.start + q.ms);
      },
    });
    await w.clock.sleep(4000);
    const during = s.filter((q) => q.start >= cutAt && q.start < healAt);
    const winIn = during.filter((q) => q.region === o.region);
    const winOut = during.filter((q) => q.region !== o.region);
    const dry = inside.filter((t) => t > cutAt && t < healAt);
    // Units nobody could buy: held inside the cut while the rest of the world was told "sold out".
    const outSoldOut = winOut.find((q) => q.out.ok && !tok(q));
    const strandedAt = outSoldOut ? trace.filter((x) => x.t >= outSoldOut.start && x.t < healAt).map((x) => x.share) : [];
    const lastTrace = trace.filter((x) => x.t < healAt).pop();
    const ids = s.flatMap((q) => tok(q) ?? []);
    return {
      atCut, soldInside: dry.length, dryMs: dry.length ? Math.max(...dry) - cutAt : 0,
      inBuy: winIn.filter((q) => tok(q)).length / Math.max(1, winIn.length), outErr: winOut.filter((q) => !q.out.ok).length / Math.max(1, winOut.length),
      stranded: strandedAt.length ? Math.max(...strandedAt) : 0, strandedMs: strandedAt.length * 100, endShare: lastTrace?.share ?? 0,
      outP99: pct(winOut.map((q) => q.ms), 0.99), dup: ids.length - new Set(ids).size, sold: ids.length, unsold: o.units - ids.length, trace,
    };
  });
}

/** How many units does one region hold at a random moment? That is what a cut would strand. */
async function holdings(rate: number, seed: number, horizonMs = 1000) {
  const w = new LimitWorld(Pool, { seed, config: { escrow: { horizonMs, minChunk: 4, lowWaterMs: 300, exhaustedBackoffMs: 100 } } });
  return w.run(async () => {
    await w.client.reset({ units: 1e6 });
    const xs: number[] = [];
    void (async () => {
      await w.clock.sleep(4000);
      for (;;) {
        for (const r of REGIONS) xs.push(w.copies(r).reduce((s, c) => s + c.share().count, 0));
        await w.clock.sleep(97);
      }
    })();
    await load(w, { ms: 14_000, rate: rate * 5, weights: UNIFORM, pick: () => ({ op: "buy" }) });
    return xs;
  });
}

/** Which ops still work, per region, when `cut` is unreachable? */
async function availability(cut: string, rate: number, seed: number) {
  const w = new LimitWorld(Mixed, { seed, timeoutMs: 1000, config: { retireAfterMs: 60_000 } });
  return w.run(async () => {
    await w.client.reset({});
    await load(w, { ms: 3000, rate: 250, weights: UNIFORM, pick: () => ({ op: w.rand() < 0.8 ? "get" : "add" }) });
    w.cut.add(cut);
    const s = await load(w, { ms: 20_000, rate: rate * 5, weights: UNIFORM, pick: () => ({ op: ["get", "add", "incr"][Math.floor(w.rand() * 3)]! }) });
    return s;
  });
}

/** The target of a leader move disappears between pre-copy and activation. */
export async function cutDuringHandoff(cutMs: number, seed: number) {
  const w = new LimitWorld(Mixed, { seed, timeoutMs: 1000, config: { leaderMinOpsPerSec: 1e9, retireAfterMs: 1e9 } });
  return w.run(async () => {
    await w.client.reset({});
    await load(w, { ms: 2000, rate: 200, weights: UNIFORM, pick: () => ({ op: "get" }) });
    void w.client.moveLeader("asia").catch(() => {});
    while (!w.count("prepare")) await w.clock.sleep(1);
    await w.clock.sleep(110); // prepare has arrived in asia; its answer is on the way back
    void (async () => {
      while (!w.count("activate")) await w.clock.sleep(1);
      w.cut.add("asia");
      await w.clock.sleep(cutMs);
      w.cut.delete("asia");
    })();
    const s = await load(w, { ms: cutMs + 3000, rate: 50, weights: { "us-east": 1, eu: 1 }, pick: () => ({ op: "incr" }) });
    const slow = s.filter((q) => q.out.ok && q.ms > 1000);
    return { worst: Math.max(...s.map((q) => q.ms)), stalled: slow.length / s.length, ok: s.filter((q) => q.out.ok).length / s.length };
  });
}

const INTERNAL = ["gossip", "borrow", "release", "setTopology", "prepare", "activate", "init", "retire"];

/** Random mix on a lossy or duplicating internal network, then check every safety property. */
export async function chaos(o: { loss?: number; dup?: Record<string, number>; seed: number; methods?: string[]; dupMaxMs?: number; moves?: boolean }) {
  let on = false;
  const w: LimitWorld = new LimitWorld(Pool2, {
    seed: o.seed,
    fault: (m) => (on && o.loss && (o.methods ?? INTERNAL).includes(m.method) && w.rand() < o.loss ? (w.rand() < 0.5 ? "request" : "reply") : null),
    dup: (m) => (on && o.dup?.[m.method] && w.rand() < o.dup[m.method]! ? w.rand() * (o.dupMaxMs ?? 2000) : null),
  } as LimitOptions);
  return w.run(async () => {
    await w.client.reset({ units: 1500 });
    on = true;
    let adds = 0, incrs = 0;
    const tokens: number[] = [];
    const seqs: number[] = [];
    const running = load(w, {
      ms: 6000, rate: 400, weights: UNIFORM,
      pick: () => ({ op: ["get", "add", "buy", "buy", "incr"][Math.floor(w.rand() * 5)]! }),
      sink: (q) => {
        if (!q.out.ok) return;
        if (q.op === "add") adds++;
        if (q.op === "incr") (incrs++, seqs.push((q.out.value as any).result));
        if (q.op === "buy") tokens.push(...(tok(q) ?? []));
      },
    });
    if (o.moves !== false)
      for (const r of ["eu", "asia"]) {
        await w.clock.sleep(1800);
        await w.client.moveLeader(r).catch(() => {});
      }
    const s = await running;
    on = false;
    await w.clock.sleep(6000);
    const st = w.leader()?.state;
    const count = st ? (Object.values(st.c) as number[]).reduce((a, b) => a + b, 0) : 0;
    return {
      ok: s.filter((q) => q.out.ok).length / s.length, p99: pct(s.filter((q) => q.out.ok).map((q) => q.ms), 0.99),
      dupTokens: tokens.length - new Set(tokens).size, oversold: Math.max(0, tokens.length - 1500),
      lostAdds: adds - count, lostSales: tokens.filter((t) => !(t in (st?.sold ?? {}))).length,
      dupIncr: seqs.length - new Set(seqs).size, leaders: w.leaders().length,
    };
  });
}

/** Sale + counter + register, so one run exercises all four classes. */
import { defineCore, lattice } from "@rt/define.js";
interface All { v: number; seq: number; c: Record<string, number>; sold: Record<string, string> }
const a0 = (): All => ({ v: 0, seq: 0, c: {}, sold: {} });
export const Pool2 = defineCore<All, { units: number }>({
  name: "Pool2",
  state: a0,
  join(a, b) {
    if (b.seq > a.seq) [a.v, a.seq] = [b.v, b.seq];
    lattice.maxMap(a.c, b.c);
    lattice.union(a.sold, b.sold);
    return a;
  },
  read: { get: (s) => s.v },
  merge: { add: (s, _a, ctx) => ({ ...a0(), c: { [ctx.replica]: (s.c[ctx.replica] ?? 0) + 1 } }) },
  escrow: {
    total: (p) => p.units,
    ops: { buy: { apply: (_s, _a, tokens) => ({ result: { tokens }, delta: { ...a0(), sold: Object.fromEntries(tokens.map((t) => [t, "u"])) } }), exhausted: () => ({ soldOut: true }) } },
  },
  exclusive: { incr: (s, _a, ctx) => ({ result: s.v + 1, delta: { ...a0(), v: s.v + 1, seq: ctx.seq } }) },
});

/** Crash one node at t = 4 s and bring it back `downMs` later (Infinity: never). */
export async function crash(who: "copy" | "leader" | "directory", downMs: number, seed: number) {
  const w = new LimitWorld(Pool2, { seed });
  return w.run(async () => {
    await w.client.reset({ units: 100_000 });
    let adds = 0;
    const tokens: number[] = [];
    const incrs: number[] = [];
    let held = 0;
    void (async () => {
      await w.clock.sleep(4000);
      const name = who === "copy" ? w.copies("eu")[0]!.name : who === "leader" ? w.leader().name : "Pool2/dir/us-east";
      if (who === "copy") held = (w.nodes.get(name) as any).share().count;
      w.kill(name, downMs);
    })();
    const s = await load(w, {
      ms: 24_000, rate: 250, weights: UNIFORM, pick: () => ({ op: ["get", "add", "buy", "incr"][Math.floor(w.rand() * 4)]! }),
      sink: (q) => {
        if (!q.out.ok) return;
        if (q.op === "add") adds++;
        if (q.op === "incr") incrs.push((q.out.value as any).result);
        if (q.op === "buy") tokens.push(...(tok(q) ?? []));
      },
    });
    await w.clock.sleep(6000);
    const L = w.leader();
    const st = L?.state;
    const count = st ? (Object.values(st.c) as number[]).reduce((a, b) => a + b, 0) : 0;
    const hit = s.filter((q) => q.start > 4000 && (who !== "copy" || q.region === "eu"));
    const bad = hit.filter((q) => !q.out.ok);
    // Units the runtime's own audit cannot find: not sold, not in the pool, not with a copy that answers.
    const au = L ? await w.client.audit().catch(() => null) : null;
    const recorded = Object.keys(au?.state.sold ?? {}).length;
    const live = au ? au.pool + Object.values(au.shares).reduce((a, b) => a + b, 0) : 0;
    return {
      ok: 1 - bad.length / hit.length, outageMs: bad.length ? Math.max(...bad.map((q) => q.start)) - 4000 : 0, held,
      gone: 100_000 - live - (au ? recorded : tokens.length),
      unsure: au ? recorded - tokens.length : 0,
      lostAdds: L ? adds - count : adds, lostSales: tokens.filter((t) => !(t in (st?.sold ?? {}))).length,
      dup: tokens.length - new Set(tokens).size + incrs.length - new Set(incrs).size,
    };
  });
}

/** Reads on a copy whose clock is off by `skew`, with the region cut for 10 s so it really is stale. */
async function skew(ms: number, seed: number) {
  const w = new LimitWorld(Mixed, { seed, skewMs: { eu: ms }, timeoutMs: 1000, config: { retireAfterMs: 60_000 } });
  return w.run(async () => {
    await w.client.reset({});
    await load(w, { ms: 2000, rate: 250, weights: UNIFORM, pick: () => ({ op: "get" }) });
    const normal = (await load(w, { ms: 4000, rate: 100, weights: { eu: 1 }, pick: () => ({ op: "get" }) })).filter((s) => s.out.ok);
    w.cut.add("eu");
    await w.clock.sleep(5000);
    const cut = (await load(w, { ms: 1000, rate: 100, weights: { eu: 1 }, pick: () => ({ op: "get" }) })).filter((s) => s.out.ok);
    const rep = (xs: Sample[]) => pct(xs.map((s) => (s.out as any).stalenessMs), 0.5);
    return { "clock error ms": ms, "healthy: read p50 ms": r1(pct(normal.map((s) => s.ms), 0.5)), "healthy: reported staleness p50": Math.round(rep(normal)), "cut 5–6 s: reported staleness p50": Math.round(rep(cut)), "cut: read p50 ms": r1(pct(cut.map((s) => s.ms), 0.5)) };
  });
}

/** One region answers `extra` ms late each way. Who else notices? */
async function slowRegion(extra: number, seed: number) {
  const w = new LimitWorld(Pool, { seed });
  return w.run(async () => {
    await w.client.reset({ units: 2000 });
    await load(w, { ms: 2000, rate: 250, weights: UNIFORM, pick: () => ({ op: "sold" }) });
    if (extra) w.slow.set("sa", extra);
    let sold = 0;
    const s: (Sample & { left: number })[] = [];
    await load(w, { ms: 8000, rate: 400, weights: UNIFORM, pick: () => ({ op: "buy" }), sink: (q) => { sold += tok(q)?.length ?? 0; s.push({ ...q, left: 2000 - sold }); } });
    const others = s.filter((q) => q.region !== "sa");
    return { others, sa: s.filter((q) => q.region === "sa") };
  });
}

export async function crashTable() {
  const crashes = [];
  for (const [who, down] of [["copy", 0], ["copy", 5000], ["copy", Infinity], ["leader", 0], ["leader", 5000], ["leader", Infinity], ["directory", 5000]] as const) {
    const rs = [];
    for (const s of SEEDS) rs.push(await crash(who, down, s));
    crashes.push({ crash: who, "back after": Number.isFinite(down) ? `${down / 1000} s` : "never", [`ops ok, next 20 s (${"copy: its region"})`]: pc(mean(rs.map((r) => r.ok)), 1), "last failure after s": r1(mean(rs.map((r) => r.outageMs)) / 1000), "units out of reach": Math.round(mean(rs.map((r) => r.gone))), "sales the client saw as an error": r1(mean(rs.map((r) => Math.max(0, r.unsure)))), "acked merges lost": Math.round(mean(rs.map((r) => r.lostAdds))), "acked sales lost": Math.round(mean(rs.map((r) => r.lostSales))), "duplicates": rs.reduce((a, r) => a + r.dup, 0) });
  }
  table("(e) Crashes (3 seeds)", crashes);
  return crashes;
}

export async function run() {
  // partitions
  const cut = [];
  const traces: any[] = [];
  for (const c of [
    { label: "plenty left, 30 s cut", units: 100_000, cutMs: 30_000, rate: 500 },
    { label: "sale ends during a 30 s cut", units: 4000, cutMs: 30_000, rate: 500 },
    { label: "same, region's clients cut off too", units: 4000, cutMs: 30_000, rate: 500, clientsToo: true },
    { label: "same, 5× the rate", units: 20_000, cutMs: 30_000, rate: 2500, clientsToo: true },
    { label: "same as row 3, calls hang instead of failing", units: 4000, cutMs: 30_000, rate: 500, clientsToo: true, timeoutMs: Infinity },
  ]) {
    const rs = [];
    for (const seed of SEEDS) rs.push(await partition({ region: "asia", timeoutMs: 1000, ...c, seed }));
    if (c.units === 4000) traces.push({ label: c.label, trace: rs[0]!.trace });
    cut.push({
      case: c.label, "share in asia at the cut": Math.round(mean(rs.map((r) => r.atCut))), "seconds of asia demand": r1(mean(rs.map((r) => r.atCut)) / (c.rate / 5)),
      "asia sold alone": Math.round(mean(rs.map((r) => r.soldInside))), "asia dry after ms": Math.round(mean(rs.map((r) => r.dryMs))), "asia buys served": pc(mean(rs.map((r) => r.inBuy)), 1), "other regions' errors": pc(mean(rs.map((r) => r.outErr)), 1),
      "stranded at sell-out": Math.round(mean(rs.map((r) => r.stranded))), "stranded for s": r1(mean(rs.map((r) => r.strandedMs)) / 1000), "others' p99 ms": Math.round(mean(rs.map((r) => r.outP99))), "duplicates": rs.reduce((a, r) => a + r.dup, 0), "unsold at end": Math.round(mean(rs.map((r) => r.unsold))),
    });
  }
  table("(a) Cut asia off for 30 s (3 seeds)", cut);

  const hold = [];
  for (const h of [250, 1000, 4000])
    for (const rate of [10, 100, 500]) {
      const xs = (await Promise.all(SEEDS.map((s) => holdings(rate, s, h)))).flat();
      hold.push({ "borrow horizon ms": h, "region's buys/s": rate, "units held, mean": Math.round(mean(xs)), "p99": pct(xs, 0.99), "max": Math.max(...xs), "mean, in seconds of demand": Math.round((100 * mean(xs)) / rate) / 100, "max, in seconds of demand": Math.round((100 * Math.max(...xs)) / rate) / 100 });
    }
  table("(a2) Units one region holds at a random moment, which is what a cut can strand", hold);

  const home = [];
  for (const [label, c, rate] of [["asia cut, 20 ops/s per region", "asia", 20], ["us-east cut (leader + directory), 1 op/s per region", "us-east", 1], ["us-east cut, 20 ops/s per region", "us-east", 20], ["us-east cut, 200 ops/s per region", "us-east", 200]] as const) {
    const s = (await Promise.all(SEEDS.map((x) => availability(c, rate, x)))).flat();
    const inn = s.filter((q) => q.region === c), out = s.filter((q) => q.region !== c);
    const f = (xs: Sample[], op: string) => okPct(xs.filter((q) => q.op === op));
    home.push({ case: label, "other regions: read": f(out, "get"), "merge": f(out, "add"), "exclusive": f(out, "incr"), "cut region: read": f(inn, "get"), "merge ": f(inn, "add"), "exclusive ": f(inn, "incr") });
  }
  table("(b) Success rate during a 20 s partition, by op class", home);

  const hand = [];
  for (const ms of [2000, 10_000, 30_000]) {
    const rs = [];
    for (const s of SEEDS) rs.push(await cutDuringHandoff(ms, s));
    hand.push({ "partition s": ms / 1000, "longest exclusive op s": r1(Math.max(...rs.map((r) => r.worst)) / 1000), "exclusive ops stalled > 1 s": pc(mean(rs.map((r) => r.stalled)), 1), "eventually ok": pc(mean(rs.map((r) => r.ok)), 1) });
  }
  table("(c) The new leader's region disappears mid-handoff; exclusive ops from us-east and eu", hand);

  // lossy / duplicating network
  const N = Number(process.env.SEEDS ?? 10);
  const lossy = [];
  const sum = (rs: any[], k: string) => rs.reduce((a, r) => a + r[k], 0);
  const line = (label: string, rs: any[]) => ({ fault: label, "ops ok": pc(mean(rs.map((r) => r.ok)), 1), "p99 ms": Math.round(mean(rs.map((r) => r.p99))), "duplicate units": sum(rs, "dupTokens"), "lost merges": sum(rs, "lostAdds"), "lost sales": sum(rs, "lostSales"), "duplicate exclusive results": sum(rs, "dupIncr"), "runs without exactly 1 leader": rs.filter((r) => r.leaders !== 1).length });
  for (const loss of [0, 0.01, 0.05, 0.1, 0.2]) {
    const rs = [];
    for (let s = 1; s <= N; s++) rs.push(await chaos({ loss, seed: s }));
    lossy.push(line(`${loss * 100}% of internal messages lost`, rs));
  }
  for (const m of INTERNAL) {
    const rs = [];
    for (let s = 1; s <= N; s++) rs.push(await chaos({ dup: { [m]: ["prepare", "activate", "init", "retire"].includes(m) ? 1 : 0.1 }, seed: s }));
    lossy.push(line(`${["prepare", "activate", "init", "retire"].includes(m) ? "every" : "10% of"} ${m} delivered again ≤ 2 s later`, rs));
  }
  table(`(d) Lost and duplicated internal messages (${N} seeds, two leader moves each)`, lossy);

  const crashes = await crashTable();

  const sk = [];
  for (const ms of [-5000, -500, 0, 500, 5000]) sk.push(await skew(ms, 1));
  table("(f) The eu copy's clock is wrong; staleness bound is 1,000 ms", sk);

  const slow = [];
  for (const x of [0, 200, 1000, 5000]) {
    const rs = [];
    for (const s of SEEDS) rs.push(await slowRegion(x, s));
    const o = rs.flatMap((r) => r.others), sa = rs.flatMap((r) => r.sa);
    slow.push({ "sa slower by ms each way": x, "others p99, >10% left": Math.round(pct(o.filter((q) => q.left > 200).map((q) => q.ms), 0.99)), "others p99, last 10%": Math.round(pct(o.filter((q) => q.left <= 200 && q.left > 0).map((q) => q.ms), 0.99)), "others max": Math.round(Math.max(...o.map((q) => q.ms))), "sa p50": Math.round(pct(sa.map((q) => q.ms), 0.5)), "sa p99": Math.round(pct(sa.map((q) => q.ms), 0.99)) });
  }
  table("(g) One slow region during a 2,000-unit sell-out at 400/s (buy latency, ms)", slow);
  save("a4-faults", { cut, hold, home, hand, lossy, crashes, sk, slow, traces });
}
