/** Runs one (variant, case, seed) at a time for run.ts. */
import { ElasticSystem } from "@bench/elastic.js";
import { drive, pct } from "@bench/drive.js";
import { build } from "@bench/workload.js";
import { SETS } from "./cases.js";
import { rig } from "./net.js";
import { VARIANTS, make } from "./variants.js";

export interface Job { set: string; variant: string; case: string; seed: number }

process.on("message", async (job: Job) => {
  const c = SETS[job.set]![job.case]!;
  const v = VARIANTS[job.variant]!;
  const sys = make(job.variant, job.seed);
  const faults = sys instanceof ElasticSystem && (c.faults || v.peers) ? rig(sys, job.seed, { faults: c.faults, peers: v.peers }) : undefined;
  try {
    const { metrics: m, attempts } = await drive(sys, build({ ...c.spec, seed: job.seed }), { ...c.opts, log: true });
    const ms = attempts.filter((a) => a.verdict === "ok" && a.t0 >= (c.opts?.warmMs ?? 0)).map((a) => Math.round(a.t1 - a.t0)).sort((x, y) => x - y);
    const w = build({ ...c.spec, seed: job.seed });
    // Stricter than the benchmark's judge: at every moment, what has been promised and not given back fits in the budget.
    let least = Infinity;
    for (const b of w.budgets) {
      const moves = attempts.filter((a) => a.r.key === b.key && a.verdict === "ok").flatMap((a): [number, number][] => [[a.t1, -a.r.est], [a.t1 + a.r.dur, a.r.est - a.r.actual]]);
      moves.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
      let free = b.units;
      for (const [, d] of moves) least = Math.min(least, (free += d));
    }
    /** What the runtime itself says about every unit, once the faults have stopped. */
    let books: string[] | undefined;
    if (sys instanceof ElasticSystem && c.faults) {
      faults!.over = true;
      books = [];
      for (const cloud of sys.clouds.values() as Iterable<any>) {
        await sys.clock.runUntil(sys.clock.t + 1000);
        for (const n of [...cloud.nodes.keys(), ...cloud.down]) if (cloud.isDown(n)) cloud.restart(n);
        await sys.clock.runUntil(sys.clock.t + 20_000);
        for (const b of w.budgets) {
          const audit = await cloud.run(() => cloud.client.get(b.key).audit());
          books.push(...audit.problems, ...audit.missing.map((n: string) => `missing ${n}`));
          if (audit.minted < audit.spent) books.push("more spent than issued");
        }
      }
    }
    // A quick refusal must not pass for a quick yes.
    const kinds = { ok: [], no: [], wrongNo: [], error: [] } as Record<string, number[]>;
    for (const x of attempts) if (x.t0 >= (c.opts?.warmMs ?? 0)) kinds[x.verdict === "ok" ? "ok" : x.verdict === "error" ? "error" : x.false ? "wrongNo" : "no"]!.push(x.t1 - x.t0);
    process.send!({
      ...job,
      p50: m.p50, p95: m.p95, p99: m.p99, p999: pct(ms, 0.999), max: ms.at(-1), n: m.attempts, ok: m.ok, overspend: m.overspend, used: m.used,
      falseRefusals: m.falseRefusals / m.attempts, errors: attempts.filter((a) => a.verdict === "error").length / m.attempts,
      last1: { p50: m.phases.last1.p50, p99: m.phases.last1.p99, n: m.phases.last1.n }, last10: { p50: m.phases.last10.p50, p99: m.phases.last10.p99, n: m.phases.last10.n },
      kinds: Object.fromEntries(Object.entries(kinds).map(([k, xs]) => [k, { n: xs.length, p50: pct(xs, 0.5), p99: pct(xs, 0.99) }])),
      messages: m.messages, rows: m.rows, dollars: m.dollarsPerMillion.total, least, books, unsure: sys instanceof ElasticSystem ? sys.unsure : 0, faults,
      /** The slowest twentieth, to pool percentiles over seeds. */
      top: ms.slice(Math.floor(ms.length * 0.95)), warm: ms.length,
    });
  } catch (e) {
    process.send!({ ...job, failed: String((e as Error).stack ?? e) });
  }
});
