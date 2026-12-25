/**
 * npm run table: medians over seeds, and the verdict of each cell.
 *
 * The rule was written before the full run:
 *  - A system qualifies if the workload's rule held on every seed and at least 99% of calls after the first 5 s were answered.
 *  - The elastic object loses if it does not qualify and a rival does. It wins over a rival that does not qualify.
 *  - Between two that qualify, compare p50 and p99 of every method that users call, the share of units served, and cost.
 *    A latency differs if it is 1.5x and 20 ms apart; served, if 2 points apart; cost, if 1.5x and $1 per million calls apart.
 *  - win: better in something and worse in nothing. lose: the reverse. Else tie: a trade, or no difference.
 *  - The cell is the worst of the results against the central object and against the standard design.
 *  - The elastic object is shown with the settings, tuned or shipped, that do better.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { Row } from "./run.js";
import { WORKLOADS } from "./workloads.js";

export interface Cell {
  ok: boolean;
  why: string;
  answered: number;
  cold: number;
  methods: Record<string, { p50: number; p99: number }>;
  phases: number[];
  served?: number;
  stale?: number;
  dollars: number;
  notes: string;
  end: string;
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

export function cell(rows: Row[]): Cell | null {
  if (!rows.length) return null;
  const rs = rows.flatMap((r) => (r.result ? [r.result] : []));
  const failed = rows.filter((r) => r.failed).map((r) => `seed ${r.seed}: ${r.failed!.split("\n")[0]}`);
  if (!rs.length) return { ok: false, why: failed.join("; "), answered: 0, cold: 0, methods: {}, phases: [], dollars: NaN, notes: "", end: "" };
  const med = (f: (r: (typeof rs)[number]) => number) => median(rs.map(f));
  const answered = med((r) => r.answered);
  const broken = [...failed, ...rows.flatMap((r) => (r.result?.verdict.broken ?? []).map((b) => `seed ${r.seed}: ${b}`))];
  if (answered < 0.99) broken.push(`${(100 * answered).toFixed(1)}% answered`);
  return {
    ok: !broken.length,
    why: broken.join("; "),
    answered,
    cold: med((r) => r.answeredCold),
    methods: Object.fromEntries(Object.keys(rs[0]!.methods).map((m) => [m, { p50: med((r) => r.methods[m]?.p50 ?? NaN), p99: med((r) => r.methods[m]?.p99 ?? NaN) }])),
    phases: [0, 1, 2].map((i) => med((r) => r.phases[i]!)),
    ...(rs[0]!.verdict.served !== undefined && { served: med((r) => r.verdict.served!) }),
    ...(rs[0]!.verdict.stale !== undefined && { stale: med((r) => r.verdict.stale!) }),
    dollars: med((r) => r.dollarsPerMillion),
    notes: rs[0]!.verdict.note ?? "",
    end: rs[0]!.end ?? "",
  };
}

export type Outcome = "win" | "tie" | "lose";
/** `e` against `r`, from the side of `e`. */
export function compare(e: Cell, r: Cell): { out: Outcome; better: string[]; worse: string[] } {
  if (!e.ok) return { out: r.ok ? "lose" : "tie", better: [], worse: [e.why] };
  if (!r.ok) return { out: "win", better: [`the other fails: ${r.why}`], worse: [] };
  const better: string[] = [];
  const worse: string[] = [];
  const say = (x: number) => (x >= 20 ? x.toFixed(0) : x.toFixed(1));
  const judge = (what: string, a: number, b: number, ratio: number, gap: number, unit = "") => {
    if (Math.max(a, b) < ratio * Math.min(a, b) || Math.abs(a - b) < gap) return;
    (a < b ? better : worse).push(`${what} ${say(a)} against ${say(b)}${unit}`);
  };
  for (const m of Object.keys(e.methods)) for (const p of ["p50", "p99"] as const) judge(`${m} ${p}`, e.methods[m]![p], r.methods[m]![p], 1.5, 20, " ms");
  judge("$ per million", e.dollars, r.dollars, 1.5, 1);
  if (e.served !== undefined && Math.abs(e.served - r.served!) >= 0.02) (e.served > r.served! ? better : worse).push(`served ${(100 * e.served).toFixed(0)}% against ${(100 * r.served!).toFixed(0)}%`);
  return { out: better.length && !worse.length ? "win" : worse.length && !better.length ? "lose" : "tie", better, worse };
}
const RANK: Record<Outcome, number> = { win: 2, tie: 1, lose: 0 };

if (process.argv[1]?.endsWith("table.ts")) {
  const dir = process.argv[2] ? `results/${process.argv[2]}` : "results"; // e.g. stays, even
  const rows = readdirSync(dir).filter((f) => f.endsWith(".json")).flatMap((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")) as Row[]);
  const pick = (w: string, rate: number, s: string) => cell(rows.filter((r) => r.workload === w && r.rate === rate && r.system === s));
  const ms = (x: number) => (Number.isNaN(x) ? "–" : x >= 20 ? x.toFixed(0) : x.toFixed(1));
  const pc = (x?: number) => (x === undefined ? "–" : `${(100 * x).toFixed(1)}%`);
  const out: string[] = ["# Results", "", "Written by `npm run table`. Simulated latencies in ms (p50 / p99) after the first 5 s, modelled dollars per million calls. Medians of the seeds. The rule of the verdict is at the top of `src/table.ts`.", "", "| workload | load | verdict | against central | against the standard design |", "|---|---|---|---|---|"];
  const detail: string[] = ["", "## Numbers", ""];
  for (const w of WORKLOADS.filter((w) => rows.some((r) => r.workload === w.name))) {
    detail.push(`### ${w.name}`, "", `Standard design: ${w.rival}.`, "", "| load | system | rule and answers | answered | first 5 s | latency by method | " + `${w.main} p50 before / during / after the move | served | stale reads | $ per million |`, "|---|---|---|---|---|---|---|---|---|---|");
    for (const rate of [10, 300, 3000]) {
      const c = Object.fromEntries(["tuned", "shipped", "central", "fast", "rival"].map((s) => [s, pick(w.name, rate, s)]));
      const names: Record<string, string> = { tuned: "elastic, tuned", shipped: "elastic, as shipped", central: "central, 1,000/s", fast: "central, 20,000/s", rival: "standard design" };
      for (const [s, x] of Object.entries(c)) {
        if (!x) continue;
        const lat = Object.entries(x.methods).map(([m, v]) => `${m} ${ms(v.p50)} / ${ms(v.p99)}`).join("; ");
        detail.push(`| ${rate} | ${names[s]} | ${x.ok ? "ok" : `**${x.why}**`}${x.notes ? ` (${x.notes})` : ""} | ${pc(x.answered)} | ${pc(x.cold)} | ${lat} | ${x.phases.map(ms).join(" / ")} | ${pc(x.served)} | ${pc(x.stale)} | ${x.dollars.toFixed(2)} |`);
      }
      if (!c.central || !c.rival) continue;
      const tries = [c.tuned, c.shipped].filter((x) => x !== null && x !== undefined).map((e) => {
        const [a, b] = [compare(e, c.central!), compare(e, c.rival!)];
        const [lo, hi] = [Math.min(RANK[a.out], RANK[b.out]), Math.max(RANK[a.out], RANK[b.out])];
        return { a, b, score: 10 * lo + hi, worst: RANK[a.out] < RANK[b.out] ? a.out : b.out };
      });
      const best = tries.sort((x, y) => y.score - x.score)[0]!;
      const words = (x: ReturnType<typeof compare>) => `${x.out}${x.better.length ? `. Better: ${x.better.join(", ")}` : ""}${x.worse.length ? `. Worse: ${x.worse.join(", ")}` : ""}`;
      out.push(`| ${w.name} | ${rate}/s | **${best.worst}** | ${words(best.a)} | ${words(best.b)} |`);
    }
    detail.push("");
  }
  writeFileSync(`${dir}/TABLE.md`, [...out, ...detail].join("\n"));
  console.log(out.join("\n"));
}
