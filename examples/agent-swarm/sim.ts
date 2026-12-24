/** Run the swarm on the deterministic simulator, against either backend. */
import { SimWorld } from "../../runtime/src/core/sim.js";
import type { SimOptions } from "../../runtime/src/core/sim.js";
import { typedClient } from "../../runtime/src/core/typed.js";
import { type SwarmOptions, makeTasks, runSwarm } from "./agents.js";
import { SWARM_CONFIG } from "./config.js";
import { PlainObject } from "./plain.js";
import { SwarmBoard } from "./swarm-board.js";

const ID = "swarm";

export interface SimSwarm extends Partial<Omit<SwarmOptions, "tasks">> {
  mode: "plain" | "elastic";
  agents: number;
  tasksPerAgent?: number;
  budgetCents?: number;
  seed?: number;
  sim?: SimOptions;
}

export async function simulate(p: SimSwarm) {
  const seed = p.seed ?? 1;
  const tasks = makeTasks(p.agents * (p.tasksPerAgent ?? 3));
  const budgetCents = p.budgetCents ?? tasks.length * 120; // about 1.7x what the list costs
  const w = new SimWorld(SwarmBoard.core, { seed, ...p.sim, config: { ...SWARM_CONFIG, ...p.sim?.config } });
  const plain = new PlainObject(SwarmBoard, { clock: w.clock, rand: w.rand, latency: w.latency, config: w.config, jitter: p.sim?.jitter ?? 0.5 });
  const boards = typedClient(SwarmBoard, w.client);
  const board = (region: string) => (p.mode === "plain" ? plain.get(region) : boards.get(ID, { region }));
  const opts: SwarmOptions = { turnMs: 3000, turns: [6, 14], claim: "pick", crash: 0.01, rampMs: 10_000, deadlineMs: 1_800_000, ...p, tasks };
  let peakCopies = 0;
  const tick = opts.onTick;
  opts.onTick = (r, now) => {
    const t = (w.client.get(ID) as any).topo as { copies: unknown[] } | null;
    peakCopies = Math.max(peakCopies, t?.copies.length ?? 0);
    tick?.(r, now);
  };

  return w.run(async () => {
    if (p.mode === "plain") plain.reset({ budgetCents, tasks });
    else await boards.create(ID, { budgetCents, tasks });
    const rec = await runSwarm({ clock: w.clock, rand: w.rand, board }, opts);
    await w.clock.sleep(15_000); // copies retire, as after a real run
    const audit = p.mode === "plain" ? plain.audit() : (await boards.admin(ID).audit())!;
    const events = p.mode === "elastic" ? (await boards.admin(ID).stats()).leader.events : [];
    return { rec, report: rec.report(budgetCents), audit, budgetCents, tasks: tasks.length, peakCopies, events, messages: w.messages };
  }, 4_000_000);
}
