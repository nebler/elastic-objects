/** Axis 5: what copies, state size, history and idle objects cost. */
import { serialize, deserialize } from "node:v8";
import { settled } from "@rt/elastic.js";
import { TicketSale } from "@ex/ticket-sale.js";
import { Mixed, Pool } from "./objects.js";
import { save, table } from "./util.js";
import { LimitWorld, REGIONS, UNIFORM, load, pct, r1 } from "./world.js";

const DAY = 86_400, MONTH_S = 30 * DAY;
const usd = (x: number) => (x >= 100 ? `$${Math.round(x).toLocaleString("en-US")}` : `$${x.toFixed(2)}`);
/** List prices from research/implementation.md §3 (Durable Objects, paid plan, above the free allowance). */
const PRICE = { reqM: 0.15, gbsM: 12.5, rowsM: 1 };

/** A fixed set of copies: the autoscaler and the leader stay put. */
async function fixed(def: any, params: any, copies: number, opts: any = {}) {
  const w = new LimitWorld(def, { seed: 1, bytes: true, ...opts, config: { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9, ...opts.config } });
  await w.run(async () => {
    await w.client.reset(params);
    for (let i = 0; i < copies; i++) await w.leader().spawnCopy(REGIONS[i % 5]!);
  });
  return w;
}

const reset = (w: LimitWorld) => { for (const k in w.byMethod) delete w.byMethod[k]; };
const tot = (w: LimitWorld, k: "n" | "bytes" | "crossBytes", skip = ["op", "topology"]) => Object.entries(w.byMethod).filter(([m]) => !skip.includes(m)).reduce((s, [, v]) => s + v[k], 0);

export async function run() {
  // (a) copies vs messages
  const gossip = [];
  for (const n of [1, 5, 10, 20, 40, 100, 200])
    for (const busy of [true, false]) {
      const w = await fixed(Mixed, {}, n);
      const r = await w.run(async () => {
        const T = 5000;
        const go = (ms: number) => (busy ? load(w, { ms, rate: Math.max(200, n * 40), weights: UNIFORM, pick: () => ({ op: w.rand() < 0.8 ? "get" : "add" }) }) : w.clock.sleep(ms).then(() => []));
        await go(1000);
        reset(w);
        const s = await go(T);
        const msgs = tot(w, "n") / (T / 1000), bytes = tot(w, "bytes") / (T / 1000), cross = tot(w, "crossBytes") / (T / 1000);
        const stale = s.filter((q) => q.op === "get" && q.out.ok).map((q) => (q.out as any).stalenessMs);
        return { copies: n, load: busy ? "busy" : "idle", "gossip RPC/s": r1(msgs), "RPC/month (star)": `${r1((msgs * MONTH_S) / 1e6)}M`, "$/month": usd(((msgs * MONTH_S) / 1e6) * PRICE.reqM), "KB/s": r1(bytes / 1024), "cross-region KB/s": r1(cross / 1024), "bytes per gossip": Math.round(bytes / msgs), "leader CPU % (0.05 ms each)": r1((msgs * 0.05) / 10), "full mesh would be": `${r1((n * (n - 1) * 20 * MONTH_S) / 1e6)}M`, "read staleness p99 ms": busy ? Math.round(pct(stale, 0.99)) : "–" };
      });
      gossip.push(r);
    }
  table("(a) Copies vs replication traffic, 50 ms gossip through the leader", gossip);

  // (b) state size
  const size = [];
  for (const kb of [1, 64, 1024, 8 * 1024, 32 * 1024, 100 * 1024]) {
    const st = { v: 1, seq: 1, c: { a: 1 }, blob: "x".repeat(kb * 1024) };
    // Real serialization cost, measured on this machine with structured clone's own codec.
    const t: number[] = [];
    let b = 0;
    for (let i = 0; i < 5; i++) {
      const a = performance.now();
      const buf = serialize(st);
      deserialize(buf);
      t.push(performance.now() - a);
      b = buf.length;
    }
    // A JSON-shaped state of the same size: many small records, which is what real objects hold.
    const rec = Object.fromEntries(Array.from({ length: (kb * 1024) / 64 }, (_, i) => [`copy/eu/0#${i}`, [i, `user-${i}-abcdef`]]));
    const a = performance.now();
    const buf = serialize(rec);
    deserialize(buf);
    const recMs = performance.now() - a;
    const w = await fixed(Mixed, { blobBytes: kb * 1024 }, 5, { bandwidthMBps: 100 });
    const r = await w.run(async () => {
      reset(w);
      const t0 = w.clock.now();
      const running = load(w, { ms: 4000, rate: 50, weights: { "us-east": 1 }, pick: () => ({ op: "incr" }) });
      await w.clock.sleep(500);
      await w.client.moveLeader("eu");
      const total = w.clock.now() - t0 - 500;
      const s = await running;
      const ev = w.events("leader_move")[0]!.detail;
      return { total, pause: Number(/paused (\d+)/.exec(ev)![1]), worst: Math.max(...s.map((q) => q.ms)), prep: w.byMethod.prepare!.bytes, act: w.byMethod.activate!.bytes };
    });
    size.push({ "state": kb >= 1024 ? `${kb / 1024} MiB` : `${kb} KiB`, "pre-copy ms (sim, 100 MB/s)": Math.round(r.total - r.pause), "exclusive pause ms (sim)": r.pause, "worst exclusive op ms (sim)": Math.round(r.worst), "bytes sent while paused": r.act, "encode+decode, one string (measured ms)": r1(pct(t, 0.5)), "encode+decode, 64-byte records (measured ms)": r1(recMs), "fits one 32 MiB RPC": b < 32 * 1024 * 1024 ? "yes" : "NO" });
  }
  table("(b) State size vs moving the leader us-east → eu with 5 copies", size);

  // (c) history: state that grows with every op, and the delta log
  const hist = [];
  for (const sales of [1000, 10_000, 50_000]) {
    const w = await fixed(TicketSale.core, { tickets: sales }, 5, { config: { escrow: { minChunk: 200, horizonMs: 1000, lowWaterMs: 300, exhaustedBackoffMs: 100 } } });
    const r = await w.run(async () => {
      await load(w, { ms: (sales / 2500) * 1000 * 1.3, rate: 2500, weights: UNIFORM, pick: (i) => ({ op: "buy", args: { userId: `user-${i}` } }) });
      await w.clock.sleep(2000);
      const L = w.leader() as any;
      return { sold: settled(TicketSale, L.state).sales.value().length, state: serialize(L.state).length, log: L.log.length, logBytes: serialize(L.log).length };
    });
    hist.push({ "tickets sold": r.sold, "state KB": Math.round(r.state / 1024), "bytes per sale": Math.round(r.state / r.sold), "log entries": r.log, "log KB": Math.round(r.logBytes / 1024) });
  }
  const perSale = hist[hist.length - 1]!["bytes per sale"] as number;
  hist.push({ "tickets sold": `${Math.round((32 * 1024 * 1024) / perSale).toLocaleString("en-US")} (extrapolated)`, "state KB": 32 * 1024, "bytes per sale": perSale, "log entries": "≤4,000", "log KB": "–" });
  table("(c) State that keeps one record per sale", hist);

  // (d) an idle object
  const w = new LimitWorld(Mixed, { seed: 1, bytes: true });
  const ticks = await w.run(async () => {
    await w.client.reset({});
    let n = 0;
    const L = w.leader() as any;
    const orig = L.tick.bind(L);
    L.tick = () => (n++, orig());
    await load(w, { ms: 3000, rate: 200, weights: UNIFORM, pick: () => ({ op: "get" }) });
    const before = w.copies().length;
    await w.clock.sleep(10_000);
    n = 0;
    reset(w);
    await w.clock.sleep(60_000);
    return { n, before, copies: w.copies().length, msgs: tot(w, "n"), nodes: w.nodes.size };
  });
  const gbs = 0.128 * MONTH_S;
  const alarms = MONTH_S / 5;
  const perObj = { duration: (gbs / 1e6) * PRICE.gbsM, alarmReq: (alarms / 1e6) * PRICE.reqM, alarmRows: (alarms / 1e6) * PRICE.rowsM };
  const idleCost = perObj.duration + perObj.alarmReq + perObj.alarmRows;
  const tickPerMin = ticks.n;
  const idle = [
    { object: "plain Durable Object", "ticks/min (sim)": 0, "DOs": 1, "can hibernate": "yes", "$/month each": "$0.00", "10k objects": "$0", "1M objects": "$0" },
    { object: "elastic object, cold, runtime as written", "ticks/min (sim)": tickPerMin, "DOs": 2, "can hibernate": tickPerMin ? "no" : "yes", "$/month each": usd(tickPerMin ? idleCost : 0), "10k objects": usd(tickPerMin ? idleCost * 1e4 : 0), "1M objects": usd(tickPerMin ? idleCost * 1e6 : 0) },
  ];
  table(`(d) An idle object, 10 s after its last request (copies ${ticks.before} → ${ticks.copies}, messages in the next minute: ${ticks.msgs})`, idle);

  // (e) borrows: does Pool's cost per sale depend on demand per region?
  const per = [];
  for (const rate of [5, 50, 500, 2000]) {
    const w = new LimitWorld(Pool, { seed: 1, bytes: true });
    const r = await w.run(async () => {
      await w.client.reset({ units: 1e6 });
      await load(w, { ms: 4000, rate, weights: UNIFORM, pick: () => ({ op: "buy" }) });
      reset(w);
      const rows0 = (w as any).storage?.rows ?? 0;
      const s = await load(w, { ms: 10_000, rate, weights: UNIFORM, pick: () => ({ op: "buy" }) });
      return { n: s.length, m: tot(w, "n"), b: tot(w, "crossBytes"), p50: pct(s.map((q) => q.ms), 0.5), copies: w.copies().length, rows: ((w as any).storage?.rows ?? 0) - rows0 };
    });
    per.push({ "buys/s (all regions)": rate, copies: r.copies, "background RPC per buy": r1((r.m / r.n) * 100) / 100, "cross-region bytes per buy": Math.round(r.b / r.n), "buy p50 ms": r1(r.p50), "storage rows per buy": Math.round((r.rows / r.n) * 100) / 100, "RPC + rows per 1M buys, elastic": usd((1 + r.m / r.n) * PRICE.reqM + (r.rows / r.n) * PRICE.rowsM), "plain, 1 row each": usd(PRICE.reqM + PRICE.rowsM) });
  }
  table("(e) Background cost per operation", per);
  save("a5-cost", { gossip, size, hist, idle, per, idleCost });
}
