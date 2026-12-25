/**
 * Plays a workload against a system. The same idea as allowance-bench/src/drive.ts, with three additions:
 * calls that start before the check (any system with `late`), what was shed, and the figures before the warm-up.
 * The ledger is kept here, outside the systems: `overspend` is money spent beyond the budget.
 */
import { REGIONS, type Request, type System, type Usage, type Verdict } from "../../allowance-bench/src/world.js";
import { PRICE, pct } from "../../allowance-bench/src/drive.js";
import type { Workload } from "../../allowance-bench/src/workload.js";

export interface Seen {
  region: string;
  /** When it was asked, ms from the start. */
  t: number;
  ms: number;
  verdict: Verdict;
}

export interface Metrics {
  requests: number;
  /** Share of requests answered yes, no, not at all, and started and then aborted. */
  ok: number;
  refused: number;
  failed: number;
  aborted: number;
  /** Before the work may start, over requests that were served, after the warm-up. */
  p50: number;
  p99: number;
  /** The same from the first request on. */
  p99All: number;
  worst: number;
  /** Until the verdict of the check is known, also when nobody waits for it. */
  verdictP50: number;
  verdictP99: number;
  /** Money: spent over the budget, in units, and what the object itself wrote down as overrun. */
  overspend: number;
  /** Paid for calls that were started and then aborted, as a share of the budget. */
  wasted: number;
  used: number;
  messages: number;
  rows: number;
  activeMs: number;
  /** Dollars per million requests, all of them. */
  cost: number;
}

export interface Late extends System {
  late?(r: Request): Promise<Verdict>;
}

export interface Options {
  warmMs?: number;
  log?: boolean;
  /** Called with the clock running, every `everyMs`. */
  watch?: { everyMs: number; f: (t: number) => void };
}

export const dollars = (u: Usage) => (u.messages + u.alarms) * PRICE.request + (u.rows + u.alarms) * PRICE.row + (u.activeMs / 1000) * PRICE.gb * PRICE.gbs;

export async function drive(system: Late, w: Workload, opts: Options = {}): Promise<{ m: Metrics; seen: Seen[] }> {
  const { clock } = system;
  let started = false;
  void system.start(w.budgets).then(() => (started = true));
  while (!started) await clock.runUntil(clock.t + 50);
  await clock.runUntil(clock.t + 2000);
  const zero = clock.t;
  const before = system.usage();
  const seen: Seen[] = [];
  const verdicts: number[] = [];
  let [open, spent, wasted] = [w.requests.length, 0, 0];
  const one = async (r: Request) => {
    const t0 = clock.t;
    let v = await system.reserve(r);
    const s: Seen = { region: r.region, t: t0 - zero, ms: clock.t - t0, verdict: v };
    seen.push(s);
    if (v !== "ok") return void verdicts.push(s.ms);
    const done = clock.t + r.dur;
    if (system.late) v = await system.late(r);
    verdicts.push(clock.t - t0);
    if (v !== "ok") {
      s.verdict = "aborted";
      spent += r.input;
      wasted += r.input;
      return;
    }
    await clock.sleep(done - clock.t);
    spent += r.actual;
    await system.settle(r);
  };
  for (const r of w.requests) clock.after(r.t, () => void one(r).finally(() => open--));
  for (let next = 0; open > 0; ) {
    await clock.runUntil(clock.t + 100);
    if (opts.watch && clock.t - zero >= next) opts.watch.f(clock.t - zero), (next += opts.watch.everyMs);
    if (clock.t - zero > w.seconds * 1000 + 600_000) throw new Error(`${open} requests never ended`);
  }
  // What follows the last request (timers, drains) is part of the bill.
  await clock.runUntil(Math.max(clock.t, zero + w.seconds * 1000));
  const after = system.usage();
  const u = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k as keyof Usage]])) as unknown as Usage;
  const n = seen.length;
  const share = (v: Verdict) => seen.filter((x) => x.verdict === v).length / n;
  const served = seen.filter((x) => x.verdict === "ok");
  const warm = served.filter((x) => x.t >= (opts.warmMs ?? 0)).map((x) => x.ms);
  const units = w.budgets.reduce((s, b) => s + b.units, 0);
  const demand = w.requests.reduce((s, r) => s + r.actual, 0);
  return {
    seen: opts.log ? seen : [],
    m: {
      requests: n, ok: share("ok"), refused: share("refused"), failed: share("error"), aborted: share("aborted"),
      p50: pct(warm, 0.5), p99: pct(warm, 0.99), p99All: pct(served.map((x) => x.ms), 0.99), worst: pct(served.map((x) => x.ms), 1),
      verdictP50: pct(verdicts, 0.5), verdictP99: pct(verdicts, 0.99),
      overspend: Math.max(0, spent - units), wasted: wasted / units, used: Math.min(units, spent) / Math.min(units, demand),
      messages: u.messages / n, rows: u.rows / n, activeMs: u.activeMs / n, cost: (dollars(u) / n) * 1e6,
    },
  };
}
export { REGIONS };
