/** Axis 7: traffic built to make the control loop do the wrong thing. */
import { Mixed, Pool } from "./objects.js";
import { save, table } from "./util.js";
import { LimitWorld, UNIFORM, load, pct, r1 } from "./world.js";

const MB = 1024 * 1024;

/** Exclusive ops whose origin alternates between two far regions. */
async function pingpong(halfMs: number, moving: boolean, home = "us-east", seed = 1) {
  const w = new LimitWorld(Mixed, { seed, bytes: true, bandwidthMBps: 100, config: { home, ...(moving ? {} : { leaderMinOpsPerSec: 1e9 }) } });
  return w.run(async () => {
    await w.client.reset({ blobBytes: MB });
    const T = 120_000;
    const s = await load(w, { ms: T, rate: 50, weights: (t) => ({ [Math.floor(t / halfMs) % 2 ? "asia" : "eu"]: 1 }), pick: () => ({ op: "incr" }) });
    const ok = s.filter((q) => q.out.ok).map((q) => q.ms);
    const mv = w.events("leader_move");
    const pause = mv.reduce((a, e) => a + Number(/paused (\d+)/.exec(e.detail)![1]), 0);
    return { moves: w.count("prepare"), p50: pct(ok, 0.5), p99: pct(ok, 0.99), mean: ok.reduce((a, b) => a + b, 0) / ok.length, pause: (pause / Math.max(1, mv.length)), ok: ok.length / s.length, mb: (w.byMethod.prepare?.bytes ?? 0) / MB, dos: [...w.nodes.keys()].filter((n) => n.includes("/leader/")).length };
  });
}

/** Short bursts from one region, spaced so its copy is retired in between. */
async function flap(o: { on: number; off: number; rate: number; blob: number }) {
  const w = new LimitWorld(Mixed, { seed: 1, bytes: true, bandwidthMBps: 100, config: { leaderMinOpsPerSec: 1e9 } });
  return w.run(async () => {
    await w.client.reset({ blobBytes: o.blob });
    const T = 120_000;
    const s = await load(w, { ms: T, rate: (t) => (t % (o.on + o.off) < o.on ? o.rate : 0), weights: { sa: 1 }, pick: () => ({ op: "get" }) });
    const spawns = w.byMethod.init!.n - 1;
    return { spawns, bytes: w.byMethod.init!.bytes, ops: s.length, p50: pct(s.map((q) => q.ms), 0.5), p99: pct(s.map((q) => q.ms), 0.99) };
  });
}

/** Step load in one region: does the autoscaler overshoot? */
async function step(rate: number) {
  const w = new LimitWorld(Mixed, { seed: 1 });
  return w.run(async () => {
    await w.client.reset({});
    let peak = 0, lost = 0, n = 0, settled = 0;
    void (async () => { for (;;) { const c = w.copies("eu").length; if (c > peak) { peak = c; } await w.clock.sleep(50); } })();
    await load(w, { ms: 12_000, rate, weights: { eu: 1 }, pick: () => ({ op: "get" }), sink: (q) => { n++; if (!q.out.ok) (lost++, (settled = Math.max(settled, q.start))); } });
    const end = w.copies("eu").length;
    return { peak, end, lost: lost / n, settled, spawns: w.byMethod.init!.n - 1, needed: Math.ceil(rate / 600) };
  });
}

/** Buyers who hop regions so every share is always in the wrong place. */
async function hop(periodMs: number) {
  const w = new LimitWorld(Pool, { seed: 1, config: { leaderMinOpsPerSec: 1e9 } });
  return w.run(async () => {
    await w.client.reset({ units: 1e6 });
    await load(w, { ms: 2000, rate: 250, weights: UNIFORM, pick: () => ({ op: "sold" }) });
    const m0 = w.count("borrow", "release");
    const R = ["eu", "asia", "sa", "us-west"];
    const s = await load(w, { ms: 40_000, rate: 200, weights: (t) => ({ [R[Math.floor(t / periodMs) % 4]!]: 1 }), pick: () => ({ op: "buy" }) });
    const ms = s.filter((q) => q.out.ok).map((q) => q.ms);
    return { p50: pct(ms, 0.5), p99: pct(ms, 0.99), msgs: (w.count("borrow", "release") - m0) / s.length };
  });
}

export async function run() {
  const pp = [];
  for (const h of [1000, 2500, 5000, 6000, 8000, 15_000, 30_000, 60_000]) {
    const a = await pingpong(h, true);
    const b = await pingpong(h, false);
    pp.push({ "flips every s": h / 1000, "leader moves / min": r1(a.moves / 2), "moving: mean ms": r1(a.mean), "moving: p50": r1(a.p50), "moving: p99": Math.round(a.p99), "fixed us-east: mean ms": r1(b.mean), "fixed: p99": Math.round(b.p99), "mean pause ms": Math.round(a.pause), "MB copied / min (1 MiB state)": r1(a.mb / 2), "leader DOs left behind": a.dos - 1 });
  }
  table("(a) 50 exclusive ops/s alternating between eu and asia for 2 min", pp);

  const fl = [];
  for (const o of [{ on: 1000, off: 5500, rate: 20, blob: 64 * 1024 }, { on: 1000, off: 7000, rate: 20, blob: MB }, { on: 1000, off: 9000, rate: 20, blob: MB }, { on: 1000, off: 9000, rate: 20, blob: 8 * MB }]) {
    const r = await flap(o);
    fl.push({ burst: `${o.on / 1000} s at ${o.rate}/s every ${(o.on + o.off) / 1000} s`, state: o.blob >= MB ? `${o.blob / MB} MiB` : `${o.blob / 1024} KiB`, "copies spawned / min": r1(r.spawns / 2), "snapshot KB per client op": Math.round(r.bytes / 1024 / r.ops), "p50 ms": r1(r.p50), "p99 ms": Math.round(r.p99) });
  }
  table("(b) Bursts from sa timed to spawn and retire its copy", fl);

  const st = [];
  for (const rate of [100, 500, 1000, 2000, 4000]) {
    const r = await step(rate);
    st.push({ "step to ops/s (one region)": rate, "copies needed at 60%": r.needed, "peak copies": r.peak, "copies after 12 s": r.end, "spawned in total": r.spawns, "ops rejected": `${r1(100 * r.lost)}%`, "last rejection at s": r1(r.settled / 1000) });
  }
  table("(c) Step load into eu from cold", st);

  const hp = [];
  for (const p of [500, 1000, 2000, 5000, 10_000]) {
    const r = await hop(p);
    hp.push({ "demand hops region every s": p / 1000, "buy p50 ms": r1(r.p50), "p99 ms": Math.round(r.p99), "borrow+release per buy": Math.round(r.msgs * 1000) / 1000 });
  }
  table("(d) 200 buys/s that hop between four regions", hp);
  save("a7-thrash", { pp, fl, st, hp });
}
