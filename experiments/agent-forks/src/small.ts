/** Four small questions with one answer each. `npm run small` writes results/small.json; the tests check the same functions. */
import { writeFileSync } from "node:fs";
import { SwarmBoard } from "../../../examples/agent-swarm/swarm-board.js";
import { SWARM_CONFIG } from "../../../examples/agent-swarm/config.js";
import { SimWorld } from "../../../runtime/src/core/sim.js";
import { typedClient } from "../../../runtime/src/core/typed.js";
import { PassBoard } from "./pass-board.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const config = { ...SWARM_CONFIG, spawnOpsPerSec: 1, retireAfterMs: 60_000 };
const tasks = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, area: "x" }));

export async function onSwarmBoard<T>(seed: number, budgetCents: number, f: (w: SimWorld, c: ReturnType<typeof typedClient<any, any, (typeof SwarmBoard)["methods"]>>) => Promise<T>) {
  const w = new SimWorld(SwarmBoard.core, { seed, config });
  const c = typedClient(SwarmBoard, w.client);
  return w.run(async () => (await c.create("b", { budgetCents, tasks: tasks(4) }), f(w, c as any)));
}
export async function onPassBoard<T>(seed: number, budgetCents: number, f: (w: SimWorld, c: ReturnType<typeof typedClient<any, any, (typeof PassBoard)["methods"]>>) => Promise<T>) {
  const w = new SimWorld(PassBoard.core, { seed, config });
  const c = typedClient(PassBoard, w.client);
  return w.run(async () => (await c.create("b", { budgetCents, tasks: tasks(4) }), f(w, c as any)));
}

/** A restored agent believes that its next call is the first with its key, and says so. In another region that call runs again. */
export const firstTwice = (declared: boolean) =>
  onSwarmBoard(3, 1000, async (w, c) => {
    // Something for every region, so that each has a copy.
    for (let i = 0; i < 40; i++) await Promise.all(REGIONS.map((region) => c.get("b", { region }).status()));
    const call = (region: string) => c.get("b", { region }).reserve({ cents: 12 }, { key: "a1:7", first: declared });
    const answers = await Promise.all([call("eu"), call("asia")]);
    await w.clock.sleep(2000);
    const a = (await c.admin("b").audit())!;
    return { firstTrue: declared, answers: answers.map((x) => x.granted), centsTaken: a.quantities.budget!.spent };
  });

/** Both copies of a forked agent finish the task that they hold. */
export const siblingsFinish = () =>
  onSwarmBoard(1, 1000, async (_, c) => {
    const eu = c.get("b", { region: "eu" });
    await eu.claim({ agent: "a", taskId: "t0" }, { key: "k1" });
    const one = await eu.complete({ agent: "a", taskId: "t0", fence: 1, refundCents: 3 }, { key: "k2" });
    const two = await c.get("b", { region: "asia" }).complete({ agent: "a", taskId: "t0", fence: 1, refundCents: 9 }, { key: "k3" });
    return [one.accepted, two.accepted];
  });

/** One agent is meant to spend at most 300 of 3,000 cents. It forks `levels` times over, and each copy spends what it can get. */
export const forkBomb = async (levels: number) => {
  const copies = 2 ** levels;
  const wallet = await onSwarmBoard(1, 3000, async (_, c) => {
    let spent = 0;
    await Promise.all(Array.from({ length: copies }, async (_, i) => {
      const at = c.get("b", { region: REGIONS[i % 5]! });
      // The limit is a number in the agent's memory, and each copy has it.
      for (let left = 300; left >= 12; left -= 12) {
        const r = await at.reserve({ cents: 12 });
        if (!r.granted) break;
        spent += 12;
      }
    }));
    return spent;
  });
  const pass = await onPassBoard(1, 3000, async (_, c) => {
    let spent = 0;
    await c.get("b", { region: "eu" }).open({ pass: "p0", cents: 300 });
    const work = async (pass: string, level: number, region: string): Promise<void> => {
      const at = c.get("b", { region });
      if (level < levels) {
        const child = `${pass}.${level}`;
        await at.split({ from: pass, to: child, of: 2, close: false });
        await Promise.all([work(child, level + 1, REGIONS[level]!), work(pass, level + 1, region)]);
        return;
      }
      for (;;) {
        const r = await at.draw({ pass, used: 12, cents: 12, chunk: 0 });
        if (!r.ok) break;
        spent += 12;
      }
      await at.quit({ pass, used: 12 });
    };
    await work("p0", 0, "eu");
    return spent;
  });
  return { meantCents: 300, budgetCents: 3000, copies, spentWithLimitInMemory: wallet, spentWithSplitPass: pass };
};

/** A child dies with money. When can its parent use it? */
export const comesBack = () =>
  onPassBoard(2, 1000, async (w, c) => {
    const at = c.get("b", { region: "eu" });
    await at.open({ pass: "parent", cents: 400 });
    await at.split({ from: "parent", to: "child", of: 2, close: false });
    const t0 = w.clock.now();
    await at.draw({ pass: "child", used: 0, cents: 12, chunk: 0 }); // and it dies here
    const other = c.get("b", { region: "us-east" });
    await other.open({ pass: "neighbour", cents: 0 });
    for (;;) {
      await other.claim({ pass: "neighbour" }); // any claim cleans up; nobody does it for you
      await at.report({ agent: "parent", tokens: 0 });
      const left = ((await c.admin("b").audit())! as any).state.passes.get("parent").left as number;
      if (left > 200) return { childHeldCents: 200, cameBackCents: left - 200, countedAsSpentCents: 12, afterSeconds: Math.round((w.clock.now() - t0) / 100) / 10 };
      await w.clock.sleep(250);
    }
  });

if (process.argv[1]?.endsWith("small.ts")) {
  const out = { kind: "simulated, virtual clock, no faults", firstTwice: [await firstTwice(true), await firstTwice(false)], siblingsBothAccepted: await siblingsFinish(), forkBomb: [await forkBomb(3), await forkBomb(5)], comesBack: await comesBack() };
  console.log(out);
  writeFileSync(new URL("../results/small.json", import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
}
