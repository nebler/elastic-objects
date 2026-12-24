/**
 * npm run swarm -- [--agents 50,500,5000] [--modes plain,elastic] [--claim pick|next]
 *                  [--budget-share 0.5] [--seed 1] [--watch] [--json]
 */
import { parseArgs } from "node:util";
import type { Recorder } from "./agents.js";
import { simulate } from "./sim.js";

const { values: a } = parseArgs({
  options: {
    agents: { type: "string", default: "50,500" },
    modes: { type: "string", default: "plain,elastic" },
    claim: { type: "string", default: "pick" },
    /** Fraction of the money the whole list is expected to cost. */
    "budget-share": { type: "string" },
    seed: { type: "string", default: "1" },
    watch: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});

const bar = (x: number, n = 24) => "█".repeat(Math.round(Math.min(1, x) * n)).padEnd(n, "░");
const EXPECTED_TASK_CENTS = 70; // 10 turns x 7 cents

for (const agents of a.agents.split(",").map(Number)) {
  for (const mode of a.modes.split(",") as ("plain" | "elastic")[]) {
    const tasks = agents * 3;
    const budgetCents = a["budget-share"] ? Math.round(tasks * EXPECTED_TASK_CENTS * Number(a["budget-share"])) : undefined;
    const cap = budgetCents ?? tasks * 120;
    const t0 = Date.now();
    const onTick = a.watch
      ? (r: Recorder, now: number) => {
          const refused = Object.values(r.refused).reduce((x, y) => x + y, 0);
          console.log(`${mode.padEnd(7)} ${String(Math.round(now / 1000)).padStart(4)}s tasks ${bar(r.completed / tasks)} ${String(r.completed).padStart(6)}  spent ${bar(r.spentCents / cap, 12)}  conflicts ${r.conflicts}  refused ${refused}`);
        }
      : undefined;
    const out = await simulate({ mode, agents, claim: a.claim as "pick" | "next", budgetCents, seed: Number(a.seed), onTick });
    const line = { mode, agents, tasks, ...out.report, budgetCents: out.budgetCents, peakCopies: out.peakCopies, leaderMoves: out.events.filter((e: any) => e.kind === "leader_move").length, realSeconds: (Date.now() - t0) / 1000 };
    console.log(a.json ? JSON.stringify(line) : line);
  }
}
