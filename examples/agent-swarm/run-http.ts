/**
 * The same swarm against local workerd, in real time. Start the worker first:
 *   npm run swarm:worker
 *   npm run swarm:http -- [--agents 50] [--modes plain,elastic] [--url http://127.0.0.1:8820]
 */
import { parseArgs } from "node:util";
import { realClock } from "../../runtime/src/core/clock.js";
import type { Outcome } from "../../runtime/src/core/node.js";
import { makeTasks, runSwarm } from "./agents.js";
import { auditBoard } from "./audit.js";

const { values: a } = parseArgs({
  options: { agents: { type: "string", default: "50" }, modes: { type: "string", default: "plain,elastic" }, url: { type: "string", default: "http://127.0.0.1:8820" } },
});

const post = async (path: string, body: unknown): Promise<any> => {
  const r = await fetch(a.url + path, { method: "POST", body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};

for (const agents of a.agents!.split(",").map(Number)) {
  for (const mode of a.modes!.split(",")) {
    const tasks = makeTasks(agents * 2);
    const budgetCents = tasks.length * 120;
    await post("/reset", { mode, params: { budgetCents, tasks } });
    const call = (region: string, op: string, args: unknown): Promise<Outcome> =>
      post("/call", { mode, region, op, args }).catch((e) => ({ ok: false, reason: "error", detail: String(e) }));
    const rec = await runSwarm(
      { clock: realClock, rand: Math.random, call },
      { agents, tasks, turnMs: 1500, turns: [6, 14], claim: "pick", crash: 0, rampMs: 5000, deadlineMs: 240_000 },
    );
    await realClock.sleep(2000);
    const audit = await post("/audit", { mode });
    const stats = await post("/stats", { mode });
    const copies = Object.values((stats.leader?.copies ?? {}) as Record<string, number>).reduce((x, y) => x + y, 0);
    console.log(JSON.stringify({ mode, agents, tasks: tasks.length, ...rec.report(budgetCents), budgetCents, copies, audit: auditBoard(audit) }));
  }
}
