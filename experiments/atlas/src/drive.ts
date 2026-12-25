/** Plays one workload at one load against one system, and measures it. */
import { seeded } from "@rt/core/clock.js";
import type { Region } from "@rt/core/regions.js";
import type { Entry, Load, Verdict, Workload } from "./workloads.js";
import { REGIONS, type System, type Usage, ZERO } from "./world.js";

export const LOADS: Load[] = [
  { rate: 10, ms: 120_000 },
  { rate: 300, ms: 60_000 },
  { rate: 3000, ms: 30_000 },
];
/** Latency and answers count from here on. The rule counts from the start. */
const WARM_MS = 5000;
/** Demand moves from us-east to asia over ten seconds in the middle of the run. */
const BEFORE: Record<string, number> = { "us-east": 0.7, eu: 0.2, asia: 0.1 };
const AFTER: Record<string, number> = { "us-east": 0.1, eu: 0.2, asia: 0.7 };
/** For the sensitivity runs: DEMAND=stays (no move) or DEMAND=even (a third each, all the time). */
const DEMAND = process.env.DEMAND ?? "moves";
export const share = (r: Region, now: number, l: Load) => {
  if (DEMAND === "even") return 1 / 3;
  if (DEMAND === "stays") return BEFORE[r]!;
  const x = Math.min(1, Math.max(0, (now - (l.ms / 2 - 5000)) / 10_000));
  return BEFORE[r]! * (1 - x) + AFTER[r]! * x;
};

/** Cloudflare list prices for Durable Objects, Workers Paid, without the free allowance, as read on 25 December 2026 (plan/benchmark.md). */
const PRICE = { request: 0.15 / 1e6, row: 1 / 1e6, gbs: 12.5 / 1e6, gb: 0.128 };

export interface Result {
  requests: number;
  answered: number;
  /** In the first five seconds, when copies are still being made. */
  answeredCold: number;
  errors: Record<string, number>;
  main: { p50: number; p99: number };
  read: { p50: number; p99: number } | null;
  /** Every method that users call. */
  methods: Record<string, { p50: number; p99: number }>;
  /** The main method's p50 by third of the run: before, while and after demand moves. */
  phases: number[];
  phases99: number[];
  verdict: Verdict;
  dollarsPerMillion: number;
  messages: number;
  rows: number;
  end?: string;
  realMs: number;
}
const pct = (xs: number[], p: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : NaN);
const stats = (es: Entry[]) => {
  const xs = es.map((e) => e.t1 - e.t0).sort((a, b) => a - b);
  return { p50: pct(xs, 0.5), p99: pct(xs, 0.99) };
};

export async function drive(sys: System, w: Workload, l: Load, seed: number, elastic: boolean): Promise<Result> {
  const began = performance.now();
  const { clock } = sys;
  let started = false;
  void sys.start().then(() => (started = true));
  await clock.runUntil(ZERO);
  if (!started) throw new Error("not started in time");
  const before = sys.usage();

  const rand = seeded(seed * 7919 + l.rate);
  const log: Entry[] = [];
  const mem = {};
  let open = 0;
  let last = false;
  const send = async (region: Region, m: string, a: any, keep: boolean) => {
    open++;
    const t0 = clock.t;
    let ans = await sys.call(region, m, a);
    // A cron job or a payment provider repeats a call that failed. All of these calls may be repeated.
    for (let i = 0; !keep && !ans.ok && i < 20; i++) {
      await clock.sleep(500);
      ans = await sys.call(region, m, a);
    }
    open--;
    if (!keep) {
      if (!ans.ok) log.push({ region, m: `cron:${m}`, a, t0, t1: clock.t, ans });
      return;
    }
    log.push({ region, m, a, t0, t1: clock.t, ans });
    if (ans.ok) w.saw?.(region, m, a, ans.value, mem);
  };
  const next = () => {
    const now = clock.t - ZERO;
    if (now >= l.ms) return void (last = true);
    let x = rand();
    const region = REGIONS.find((r) => (x -= share(r, now, l)) < 0) ?? "eu";
    const { m, a } = w.gen(rand, region, now, l, mem, share(region, now, l) * l.rate);
    void send(region, m, a, true);
    clock.after((-Math.log(1 - rand()) * 1000) / l.rate, next);
  };
  for (const c of w.cron?.(l) ?? []) if (elastic || !c.elasticOnly) clock.after(c.at, () => void send("us-east", c.m, c.a, false));
  clock.after(0, next);
  while (!last || open) {
    await clock.runUntil(clock.t + 100);
    if (clock.t > ZERO + l.ms + 60_000) throw new Error(`${open} calls never ended`);
  }
  const after = sys.usage();
  const end: string | undefined = (sys as { copies?: () => string }).copies?.();
  // Everything on its way arrives, then the books are looked at.
  await clock.runUntil(clock.t + 3000);
  let final: any;
  let done = false;
  let failed: unknown;
  sys.final().then((v) => ((final = v), (done = true)), (e) => ((failed = e), (done = true)));
  while (!done) await clock.runUntil(clock.t + 100);
  if (failed) throw failed;

  const calls = log.filter((e) => !e.m.startsWith("cron:"));
  const warm = calls.filter((e) => e.t0 >= ZERO + WARM_MS);
  const cold = calls.filter((e) => e.t0 < ZERO + WARM_MS);
  const ok = warm.filter((e) => e.ans.ok);
  const errors: Record<string, number> = {};
  for (const e of log) if (!e.ans.ok) errors[`${e.m} ${(e.ans as any).why}`] = (errors[`${e.m} ${(e.ans as any).why}`] ?? 0) + 1;
  const main = ok.filter((e) => e.m === w.main);
  const cut = [ZERO, ZERO + l.ms / 2 - 5000, ZERO + l.ms / 2 + 5000, Infinity];
  const thirds = [0, 1, 2].map((i) => stats(main.filter((e) => e.t0 >= cut[i]! && e.t0 < cut[i + 1]!)));
  const u = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k as keyof Usage]])) as unknown as Usage;
  const dollars = (u.messages + u.alarms) * PRICE.request + (u.rows + u.alarms) * PRICE.row + (u.activeMs / 1000) * PRICE.gb * PRICE.gbs;
  return {
    requests: calls.length,
    answered: ok.length / warm.length,
    answeredCold: cold.filter((e) => e.ans.ok).length / Math.max(1, cold.length),
    errors,
    main: stats(main),
    read: w.read ? stats(ok.filter((e) => e.m === w.read)) : null,
    methods: Object.fromEntries([...new Set(ok.map((e) => e.m))].sort().map((m) => [m, stats(ok.filter((e) => e.m === m))])),
    phases: thirds.map((x) => x.p50),
    phases99: thirds.map((x) => x.p99),
    verdict: w.judge(calls, final, l, elastic ? "elastic" : "rival"),
    dollarsPerMillion: (dollars / calls.length) * 1e6,
    messages: u.messages / calls.length,
    rows: u.rows / calls.length,
    end,
    realMs: performance.now() - began,
  };
}
