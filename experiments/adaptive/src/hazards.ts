/**
 * tsx src/hazards.ts <part>     writes results/hazards-<part>.json
 *   burst       a quiet object with one copy gets a crowd
 *   flapping    demand that goes up and down, or from region to region, faster and slower than the policy notices
 *   guarantee   loss, doubled messages and crashes while copies, moves and the last units come and go
 *               DEAF=1: and no copy ever gets a reply to its gossip. POLICY=fixed: today's policy, switching as fast.
 *               FROM, SEEDS: which seeds
 */
import { writeFileSync } from "node:fs";
import { build } from "../../allowance-bench/src/workload.js";
import { pct } from "../../allowance-bench/src/drive.js";
import { seeded } from "@rt/core/clock.js";
import { tuning } from "@rt/core/adaptive.js";
import { names } from "@rt/core/node.js";
import { SimWorld } from "@rt/core/sim.js";
import { Allowance } from "../../allowance-bench/src/allowance.js";
import { REGIONS, drive } from "./drive.js";
import { inside } from "./inspect.js";
import { Elastic, SYSTEMS } from "./systems.js";

const part = process.argv[2] ?? "burst";
const FIVE = Object.fromEntries(REGIONS.map((r) => [r, 1]));
const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;
const rows: unknown[] = [];
const add = (r: unknown) => (rows.push(r), console.log(JSON.stringify(r, (_, v) => (typeof v === "number" ? Number(v.toPrecision(4)) : v))));
const SEEDS = [1, 2, 3];

if (part === "burst")
  for (const crowd of [100, 500, 1500, 3000])
    for (const system of ["A", "A+", "E", "E*", "X", "X+"]) {
      const runs = [];
      for (const seed of crowd > 1000 ? [1] : SEEDS) {
        const w = build({ seed, seconds: 40, rate: crowd, fill: 4, weights: FIVE, rateAt: (ms) => (ms < 30_000 ? 1 / crowd : 1) });
        const { seen } = await drive(SYSTEMS[system]!(seed), w, { log: true });
        const crowdSeen = seen.filter((x) => x.t >= 30_000);
        const second = (s: number) => crowdSeen.filter((x) => Math.floor((x.t - 30_000) / 1000) === s);
        const slow = (s: number) => pct(second(s).filter((x) => x.verdict === "ok").map((x) => x.ms), 0.99);
        const lost = (xs: typeof seen) => xs.filter((x) => x.verdict === "error").length / Math.max(1, xs.length);
        let calm = 10;
        while (calm > 0 && slow(calm - 1) < 100 && lost(second(calm - 1)) === 0) calm--;
        runs.push({ shed: lost(crowdSeen), first: slow(0), last: slow(9), calm });
      }
      add({ crowd, system, shedShare: mid(runs.map((r) => r.shed)), p99FirstSecond: mid(runs.map((r) => r.first)), p99TenthSecond: mid(runs.map((r) => r.last)), secondsUntilP99Under100: mid(runs.map((r) => r.calm)) });
    }

if (part === "flapping") {
  const patterns: Record<string, (every: number) => object> = {
    "2 or 60/s": (every) => ({ rate: 60, weights: FIVE, rateAt: (ms: number) => (Math.floor(ms / every) % 2 ? 1 : 1 / 30) }),
    "all from one region, then another": (every) => ({ rate: 30, weightsAt: (x: number) => ({ [REGIONS[Math.floor((x * 180_000) / every) % 5]!]: 1 }) }),
  };
  for (const [pattern, spec] of Object.entries(patterns))
    for (const everySec of [3, 10, 30, 60])
      for (const system of ["A", "E", "E*", "X", "X+"]) {
        const runs: any[] = [];
        for (const seed of SEEDS) {
          const sys = SYSTEMS[system]!(seed);
          const { m } = await drive(sys, build({ seed, seconds: 180, fill: 4, ...spec(everySec * 1000) } as any));
          runs.push({ ...m, ...(sys instanceof Elastic ? inside(sys) : { started: 0, moves: 0 }) });
        }
        const f = (k: string) => mid(runs.map((r: any) => r[k]));
        add({ pattern, everySec, system, p50: f("p50"), p99: f("p99"), cost: f("cost"), started: f("started"), moves: f("moves"), ok: f("ok") });
      }
}

if (part === "guarantee") {
  // Switches every few hundred ms, and a budget for about two thirds of the demand, so that the end comes under fire.
  Object.assign(tuning, { tauMs: 500, overhead: 5, batch: 5, calmMs: 300, votes: 10, moveEveryMs: 500, hot: 0.3 });
  const total = { policy: process.env.POLICY ?? "adaptive", everyGossipReplyLost: !!process.env.DEAF, firstSeed: Number(process.env.FROM ?? 1), seeds: 0, calls: 0, admitted: 0, unknown: 0, started: 0, moves: 0, crashes: 0, retreats: 0, oversold: 0, auditProblems: 0, unitsUnaccounted: 0 };
  const from = Number(process.env.FROM ?? 1);
  for (let seed = from; seed < from + Number(process.env.SEEDS ?? 50); seed++) {
    const UNITS = 250_000;
    let calm = true;
    const w: SimWorld = new SimWorld(Allowance.core, { seed, config: (process.env.POLICY === "fixed" ? { spawnOpsPerSec: 5, retireAfterMs: 1500, leaderCooldownMs: 1500 } : { policy: "adaptive" }) as any, fault: () => (!calm && w.rand() < 0.02 ? (w.rand() < 0.5 ? "request" : "reply") : null) });
    const inner = w.net.call.bind(w.net);
    let retreats = 0;
    const had = new Map<string, boolean>();
    (w.net as any).call = async (from: string, to: string, method: string, args: any) => {
      if (!calm && method !== "op" && w.rand() < 0.03) void w.clock.sleep(w.rand() * 2000).then(() => inner(from, to, method, structuredClone(args))).catch(() => {});
      const r: any = await inner(from, to, method, args);
      if (method === "gossip") {
        if (!calm && process.env.DEAF) throw new Error("reply lost");
        if (r?.tail && !had.get(args.from)) retreats++;
        had.set(args.from, !!r?.tail);
      }
      return r;
    };
    await w.run(() => w.client.create({ units: UNITS }));
    calm = false;
    void (async () => {
      while (!calm) {
        await w.clock.sleep(600);
        const ns = [...w.nodes.keys()].filter((n) => !n.includes("/dir/"));
        if (!calm) w.crash(ns[Math.floor(w.rand() * ns.length)]!, w.rand() * 500);
      }
    })();
    const rand = seeded(seed * 31);
    /** Units that callers know they hold or spent; units of calls whose fate they do not know. */
    let [known, doubt] = [0, 0];
    const calls: Promise<void>[] = [];
    await w.run(async () => {
      for (let i = 0; i < 3000; i++) {
        await w.clock.sleep(-5 * Math.log(1 - rand()));
        const phase = REGIONS[Math.floor(i / 500) % 5]!;
        const at = rand() < 0.7 ? phase : REGIONS[Math.floor(rand() * 5)]!;
        const est = 100 + Math.floor(rand() * 300);
        const cost = Math.floor(est * (0.3 + 0.7 * rand()));
        calls.push(
          (async () => {
            const out: any = await w.client.call(at, "reserve", { units: est }, rand() < 0.3 ? { waits: false } : {});
            total.calls++;
            if (!out.ok) return void (out.ran === "unknown" && ((doubt += est), total.unknown++));
            if (!out.value) return;
            total.admitted++;
            known += est;
            await w.clock.sleep(200 + rand() * 500);
            const s: any = await w.client.call(at, "settle", { held: est, cost }, { waits: false });
            if (s.ok) known -= est - cost;
            else if (s.ran === "unknown") doubt += est - cost;
          })(),
        );
      }
      await Promise.all(calls);
    });
    calm = true;
    await w.advance(30_000);
    const a = (await w.run(() => w.client.audit()))!;
    // Net spending by the runtime's own count of serials: taken minus put back.
    const net = a.spent - (a.minted - UNITS);
    total.seeds++;
    total.started += [...w.nodes.values()].reduce((s: number, n: any) => Math.max(s, n.nextCopy ?? 0), 0);
    total.moves += Math.max(...[...w.nodes.keys()].filter((n) => n.includes("/leader/")).map((n) => names.parse(n).gen));
    total.crashes += w.crashes;
    total.retreats += retreats;
    if (net > UNITS || known - doubt > UNITS) total.oversold++;
    if (!a.consistent) total.auditProblems++, console.log(seed, a.missing, a.problems, `minted ${a.minted} spent ${a.spent} pool ${a.pool}`, a.shares);
    if (Math.abs(net - known) > doubt) total.unitsUnaccounted++;
  }
  add(total);
}
writeFileSync(`results/hazards-${part}${process.env.AS ?? ""}.json`, `${JSON.stringify({ kind: "simulated", part, rows }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v), 1)}\n`);
