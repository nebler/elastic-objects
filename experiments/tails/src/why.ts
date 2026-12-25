/** tsx [--tsconfig tsconfig.base.json] src/why.ts: reproduces the three losses and says where the slow requests spend their time. */
import { writeFileSync } from "node:fs";
import { ElasticSystem } from "@bench/elastic.js";
import { drive, pct } from "@bench/drive.js";
import { build, type Spec } from "@bench/workload.js";
import { TUNED, near } from "@bench/systems.js";
import { PHASES, Tracer, tagged, type Story } from "./trace.js";

const CASES: { name: string; spec: Omit<Spec, "seed">; warmMs: number; seeds: number; config: any; claim: string }[] = [
  { name: "exhaustion, E*", spec: { seconds: 60, rate: 50, fill: 0.7 }, warmMs: 0, seeds: 3, config: TUNED, claim: "p99 856 ms" },
  { name: "bursty trace, E*", spec: { seconds: 75, rate: 50, fill: 1.3, trace: "burstgpt" }, warmMs: 15_000, seeds: 5, config: TUNED, claim: "p99 1,109 ms" },
  { name: "shipped defaults, E", spec: { seconds: 75, rate: 50, fill: 1.3 }, warmMs: 15_000, seeds: 5, config: {}, claim: "p99 489 ms" },
];
const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const out: any[] = [];
for (const c of CASES) {
  const p99s: number[] = [];
  const slow: Story[] = [];
  const counts: Record<string, number> = {};
  let n = 0;
  for (let seed = 1; seed <= c.seeds; seed++) {
    const w = build({ ...c.spec, seed });
    const sys = new ElasticSystem(seed, { ...near, config: c.config, dialect: tagged });
    const t = new Tracer().install();
    t.watch(sys);
    const { metrics, attempts } = await drive(sys, w, { warmMs: c.warmMs, log: true });
    const names = [...sys.clouds.values()].flatMap((x) => [...x.nodes.keys()]);
    const stories = t.finish((r) => names.filter((n) => n.includes(`/copy/${r}/`)));
    p99s.push(metrics.p99);
    for (const [k, v] of Object.entries(t.counts)) counts[k] = (counts[k] ?? 0) + v;
    const ok = new Set(attempts.filter((a) => a.verdict === "ok" && a.t0 >= c.warmMs).map((a) => a.r.id));
    n += ok.size;
    slow.push(...stories.filter((s) => ok.has(s.id) && s.t1 - s.t0 >= metrics.p99));
  }
  const total = slow.reduce((s, x) => s + x.t1 - x.t0, 0);
  const share = Object.fromEntries(PHASES.map((p) => [p, slow.reduce((s, x) => s + x.phases[p], 0) / total]));
  const row = {
    case: c.name, claim: c.claim, p99: mid(p99s), p99s, requests: n, slow: slow.length, meanMs: total / slow.length, share,
    borrowsPerSlow: slow.reduce((s, x) => s + x.waits.length, 0) / slow.length,
    joined: slow.filter((s) => s.waits[0]?.joined).length / slow.length,
    /** The borrow it waited for came back, and there still was too little. */
    tooLittle: slow.filter((s) => s.waits.some((w) => (w.got ?? 0) < w.need)).length / slow.length,
    forwarded: slow.filter((s) => s.forward).length / slow.length,
    regions: Object.fromEntries([...new Set(slow.map((s) => s.region))].map((r) => [r, slow.filter((s) => s.region === r).length])),
    perRequest: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, v / n])),
    examples: slow.sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0)).filter((_, i) => i % Math.ceil(slow.length / 4) === 0).map((s) => ({ ...s, ms: s.t1 - s.t0 })),
  };
  out.push(row);
  console.log(`\n${c.name}: p99 ${mid(p99s).toFixed(0)} (benchmark: ${c.claim}); seeds ${p99s.map((x) => x.toFixed(0))}; slowest 1%: ${slow.length} requests, mean ${row.meanMs.toFixed(0)} ms`);
  console.log("  time:", PHASES.map((p) => `${p} ${(100 * share[p]!).toFixed(0)}%`).join(", "));
  console.log(`  borrows waited for ${row.borrowsPerSlow.toFixed(2)}, joined one under way ${(100 * row.joined).toFixed(0)}%, too little came ${(100 * row.tooLittle).toFixed(0)}%, forwarded ${(100 * row.forwarded).toFixed(0)}%`, JSON.stringify(row.regions), JSON.stringify(row.perRequest));
}
writeFileSync(process.argv[2] ?? "results/why.json", JSON.stringify({ kind: "simulated", rows: out }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v), 1) + "\n");
