/**
 * npm run <set> [-- plain|elastic]     sets: damage, remedies, tight, cost
 * Writes results/<set>-<mode>.json. SEEDS=n (default 10). All times are virtual.
 */
import { writeFileSync } from "node:fs";
import { type Counts, EVENTS, EXPECTED_CENTS_PER_TASK, type EventKind, RULES, type Rules, run } from "./agents.js";
import type { Mode } from "./world.js";

const [set = "damage", only] = process.argv.slice(2);
const SEEDS = Number(process.env.SEEDS ?? 10);
const AGENTS = 20;
const TASKS = 60;
const today: string[] = ["step keys", "fresh keys"];
const all = Object.entries(RULES) as [string, Rules][];
const HALF = Math.round((TASKS * EXPECTED_CENTS_PER_TASK) / 2);
const plans: Record<string, { rules: [string, Rules][]; events: readonly EventKind[]; budgetCents?: number }> = {
  damage: { rules: all.filter(([n]) => today.includes(n)), events: EVENTS },
  remedies: { rules: all.filter(([n]) => !today.includes(n)), events: EVENTS },
  tight: { rules: all, events: ["fork"], budgetCents: HALF },
  cost: { rules: [["lineage keys", RULES["lineage keys"]], ["pass", RULES.pass], ["pass, 4 turns a draw", { ...RULES.pass, batch: 4 }]], events: ["none", "kill"] },
};
const plan = plans[set]!;

const at = (xs: number[], q: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor(q * xs.length))]!) : null);
for (const mode of (only ? [only] : ["plain", "elastic"]) as Mode[]) {
  const rows = [];
  for (const [name, rules] of plan.rules) for (const event of plan.events) {
    const sums: Record<string, number> = {};
    const latency: Record<string, number[]> = {};
    const doneTwice: number[] = [];
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { truth, audit: _, ...c } = await run({ mode, rules, event, seed, agents: AGENTS, tasks: TASKS, events: 10, budgetCents: plan.budgetCents });
      for (const k in c) sums[k] = (sums[k] ?? 0) + c[k as keyof Counts];
      doneTwice.push(c.doneTwice);
      for (const [op, xs] of Object.entries(truth.latency)) (latency[op] ??= []).push(...xs);
    }
    for (const k of ["finishSeconds", "uncountedTokensPct"]) sums[k] = Math.round((sums[k]! / SEEDS) * 10) / 10;
    const ms = Object.fromEntries(Object.entries(latency).map(([op, xs]) => (xs.sort((a, b) => a - b), [op, { n: xs.length, p50: at(xs, 0.5), p99: at(xs, 0.99) }])));
    rows.push({ rules: name, event, ...sums, doneTwiceBySeed: doneTwice, ms });
    console.log(mode, name, event, JSON.stringify(sums));
  }
  const about = { kind: "simulated", mode, seeds: SEEDS, agents: AGENTS, tasks: TASKS, budgetCents: plan.budgetCents ?? TASKS * 120, note: "sums over all seeds; finishSeconds and uncountedTokensPct are means; ms on the virtual clock" };
  writeFileSync(new URL(`../results/${set}-${mode}.json`, import.meta.url), `${JSON.stringify(about).slice(0, -1)},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}\n`);
}
