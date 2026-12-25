/**
 * Plays a workload against a system and judges it from outside.
 *
 * The judge keeps its own ledger. A refusal is called false only if a central
 * ledger could have covered the hold at every moment between the request and
 * its answer, counting other holds from the moment they were asked for and
 * refunds from the moment the system had confirmed them. No order of events
 * makes such a refusal right.
 */
import { Speculative } from "./baselines.js";
import type { Region } from "@rt/core/regions.js";
import { REGIONS, type Request, type System, type Usage, type Verdict } from "./world.js";
import type { Workload } from "./workload.js";

export interface Options {
  partition?: { region: Region; from: number; to: number };
  /** Refused requests try again this often, at this distance. */
  retries?: { times: number; gapMs: number };
  /** Count only budgets' requests from this time on in the latency figures (ms). */
  warmMs?: number;
  /** Keep one line per request. */
  log?: boolean;
}

interface Attempt {
  r: Request;
  t0: number;
  t1: number;
  verdict: Verdict;
  false: boolean;
}

export interface Metrics {
  requests: number;
  attempts: number;
  ok: number;
  /** Attempts refused although the budget could have covered them at any moment. */
  falseRefusals: number;
  /** Attempts that ended without a yes or no, while the budget could have covered them. */
  errorsWhileFunded: number;
  /** ... as a share of the attempts that the budget could have covered. */
  avoidableShare: number;
  /** Money spent beyond the budget, over all budgets, as a share of the money budgeted. */
  overspend: number;
  overspendWorst: number;
  overspentBudgets: number;
  /** Share of min(budget, demand) that was really spent on served requests. */
  used: number;
  p50: number;
  p95: number;
  p99: number;
  byRegion: Record<Region, { n: number; p50: number; p99: number; ok: number }>;
  /** The same figures by how much of the budget was free when the request was made. Only requests that it could cover then. */
  phases: Record<"plenty" | "last10" | "last1", { n: number; p50: number; p99: number; avoidable: number }>;
  usage: Usage;
  /** Per attempt. */
  messages: number;
  rows: number;
  dollarsPerMillion: { requests: number; rows: number; duration: number; total: number };
}

export interface Run {
  metrics: Metrics;
  attempts: Attempt[];
}

export const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};

/** Cloudflare list prices, Workers Paid, without the free allowance, read 25 December 2026. */
export const PRICE = { request: 0.15 / 1e6, row: 1 / 1e6, gbs: 12.5 / 1e6, gb: 0.128 };

export async function drive(system: System, w: Workload, opts: Options = {}): Promise<Run> {
  const { clock } = system;
  let started = false;
  void system.start(w.budgets).then(() => (started = true));
  while (!started) await clock.runUntil(clock.t + 50);
  await clock.runUntil(clock.t + 1000);
  const zero = clock.t;
  const before = system.usage();

  const attempts: Attempt[] = [];
  /** Per budget: when free units change, by how much. */
  const moves = new Map<string, [t: number, d: number][]>(w.budgets.map((b) => [b.key, []]));
  const spent = new Map<string, number>(w.budgets.map((b) => [b.key, 0]));
  let open = w.requests.length;

  const one = async (r: Request) => {
    const tries = 1 + (opts.retries?.times ?? 0);
    for (let k = 0; k < tries; k++) {
      if (k) await clock.sleep(opts.retries!.gapMs);
      const a: Attempt = { r, t0: clock.t, t1: 0, verdict: await system.reserve(r), false: false };
      a.t1 = clock.t;
      attempts.push(a);
      if (a.verdict !== "ok") continue;
      const m = moves.get(r.key)!;
      m.push([a.t0, -r.est]);
      const done = clock.t + r.dur;
      if (system instanceof Speculative && (await system.late(r)) === "aborted") {
        a.verdict = "aborted";
        spent.set(r.key, spent.get(r.key)! + r.input);
        m.push([clock.t, r.est - r.input]);
        continue;
      }
      await clock.sleep(done - clock.t);
      spent.set(r.key, spent.get(r.key)! + r.actual);
      if (r.actual > r.est) m.push([clock.t, r.est - r.actual]);
      await system.settle(r);
      if (r.actual < r.est) m.push([clock.t, r.est - r.actual]);
      break;
    }
  };
  for (const r of w.requests) clock.after(r.t, () => void one(r).finally(() => open--));
  const p = opts.partition;
  if (p) {
    clock.after(p.from, () => void system.cut.add(p.region));
    clock.after(p.to, () => void system.cut.delete(p.region));
  }
  while (open > 0) {
    await clock.runUntil(clock.t + 100);
    if (clock.t - zero > w.seconds * 1000 + 600_000) throw new Error(`${open} requests never ended`);
  }
  const after = system.usage();

  // ---- the judge ----
  const units = new Map(w.budgets.map((b) => [b.key, b.units]));
  const phases: Record<keyof Metrics["phases"], Attempt[]> = { plenty: [], last10: [], last1: [] };
  let funded = 0;
  for (const [key, list] of moves) {
    list.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const at: number[] = [];
    const free: number[] = [];
    let f = units.get(key)!;
    for (const [t, d] of list) {
      f += d;
      if (at[at.length - 1] === t) free[free.length - 1] = Math.min(free[free.length - 1]!, f);
      else at.push(t), free.push(f);
    }
    for (const a of attempts) {
      if (a.r.key !== key) continue;
      let [lo, hi] = [0, at.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (at[mid]! < a.t0) lo = mid + 1;
        else hi = mid;
      }
      let least = lo ? free[lo - 1]! : units.get(key)!;
      const first = least;
      for (let i = lo; i < at.length && at[i]! <= a.t1; i++) least = Math.min(least, free[i]!);
      if (a.verdict !== "ok") a.false = least >= a.r.est;
      if (a.verdict === "ok" || a.false) funded++;
      const share = first / units.get(key)!;
      if (first >= a.r.est) phases[share >= 0.1 ? "plenty" : share >= 0.01 ? "last10" : "last1"].push(a);
    }
  }

  const n = attempts.length;
  const ok = attempts.filter((a) => a.verdict === "ok");
  const warm = ok.filter((a) => a.t0 - zero >= (opts.warmMs ?? 0));
  const ms = (xs: Attempt[]) => xs.map((a) => a.t1 - a.t0);
  const falseRefusals = attempts.filter((a) => a.false && a.verdict === "refused").length;
  const errorsWhileFunded = attempts.filter((a) => a.false && a.verdict !== "refused").length;
  const over = w.budgets.map((b) => Math.max(0, spent.get(b.key)! - b.units) / b.units);
  const total = w.budgets.reduce((s, b) => s + b.units, 0);
  const demand = new Map<string, number>();
  for (const r of w.requests) demand.set(r.key, (demand.get(r.key) ?? 0) + r.actual);
  const usage = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k as keyof Usage]])) as unknown as Usage;
  const $ = {
    requests: (usage.messages + usage.alarms) * PRICE.request,
    rows: (usage.rows + usage.alarms) * PRICE.row,
    duration: (usage.activeMs / 1000) * PRICE.gb * PRICE.gbs,
  };
  const per = (x: number) => (x / n) * 1e6;
  return {
    attempts: opts.log ? attempts.map((a) => ({ ...a, t0: a.t0 - zero, t1: a.t1 - zero })) : [],
    metrics: {
      requests: w.requests.length,
      attempts: n,
      ok: ok.length,
      falseRefusals,
      errorsWhileFunded,
      avoidableShare: funded ? (falseRefusals + errorsWhileFunded) / funded : 0,
      overspend: w.budgets.reduce((s, b, i) => s + over[i]! * b.units, 0) / total,
      overspendWorst: Math.max(...over),
      overspentBudgets: over.filter((x) => x > 0).length / over.length,
      used: w.budgets.reduce((s, b) => s + Math.min(b.units, spent.get(b.key)!), 0) / w.budgets.reduce((s, b) => s + Math.min(b.units, demand.get(b.key)!), 0),
      p50: pct(ms(warm), 0.5),
      p95: pct(ms(warm), 0.95),
      p99: pct(ms(warm), 0.99),
      byRegion: Object.fromEntries(
        REGIONS.map((r) => {
          const xs = warm.filter((a) => a.r.region === r);
          const all = attempts.filter((a) => a.r.region === r);
          return [r, { n: xs.length, p50: pct(ms(xs), 0.5), p99: pct(ms(xs), 0.99), ok: all.length ? all.filter((a) => a.verdict === "ok").length / all.length : 1 }];
        }),
      ),
      phases: Object.fromEntries(
        Object.entries(phases).map(([k, xs]) => {
          const yes = ms(xs.filter((a) => a.verdict === "ok"));
          return [k, { n: xs.length, p50: pct(yes, 0.5), p99: pct(yes, 0.99), avoidable: xs.length ? xs.filter((a) => a.false).length / xs.length : 0 }];
        }),
      ) as Metrics["phases"],
      usage,
      messages: usage.messages / n,
      rows: usage.rows / n,
      dollarsPerMillion: { requests: per($.requests), rows: per($.rows), duration: per($.duration), total: per($.requests + $.rows + $.duration) },
    },
  };
}
