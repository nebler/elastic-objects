import { describe, expect, it } from "vitest";
import { Leader } from "../../runtime/src/core/leader.js";
import { SimWorld } from "../../runtime/src/core/sim.js";
import { typedClient } from "../../runtime/src/core/typed.js";
import { MAX_TURN_CENTS } from "./agents.js";
import { auditBoard } from "./audit.js";
import { SWARM_CONFIG } from "./config.js";
import { type SimSwarm, simulate } from "./sim.js";
import { LEASE_MS, SwarmBoard } from "./swarm-board.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const small = (over: Partial<SimSwarm> = {}): SimSwarm => ({ mode: "elastic", agents: 60, turnMs: 1000, turns: [3, 6], rampMs: 2000, ...over });

function expectSafe(out: Awaited<ReturnType<typeof simulate>>) {
  expect(out.report.doubleClaimed).toBe(0);
  expect(out.report.overspendCents).toBe(0);
  expect(auditBoard(out.audit)).toMatchObject({ ok: true });
}

describe("agent swarm", () => {
  it.each(["plain", "elastic"] as const)("%s: finishes the list, one completion per task", async (mode) => {
    const out = await simulate(small({ mode, crash: 0 }));
    expect(out.report.completed).toBe(out.tasks);
    expect(out.audit.state.done.value()).toBe(out.tasks);
    expect(out.report.evictedLive).toBe(0);
    expectSafe(out);
  });

  it("never double-claims or overspends, over many seeds, claim modes and crashes", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 10); seed++) {
      const out = await simulate(small({ seed, crash: 0.1, claim: seed % 2 ? "pick" : "next", sim: { jitter: 1, config: { retireAfterMs: 2000, leaderCooldownMs: 1000 } } }));
      expectSafe(out);
      expect(out.report.evictedLive).toBe(0);
    }
  });

  it("stops at the budget when the list costs more than the budget", async () => {
    for (let seed = 1; seed <= 5; seed++) {
      const budgetCents = 1500;
      const out = await simulate(small({ seed, budgetCents, crash: 0 }));
      expectSafe(out);
      expect(out.report.budgetHalted).toBeGreaterThan(0);
      expect(out.report.completed).toBeLessThan(out.tasks);
      // Not just safe but useful: most of the money was spent.
      expect(out.report.spentCents).toBeGreaterThan(budgetCents * 0.6);
    }
  });

  it("counts every acknowledged token report exactly once", async () => {
    const out = await simulate(small({ crash: 0 }));
    const { tokens } = out.audit.state;
    for (const [agent, n] of out.rec.ackedTokens) expect(tokens.at(agent).value()).toBe(n);
  });

  it("recovers a dead agent's task after the lease, and fences the old holder", async () => {
    const w = new SimWorld(SwarmBoard.core, { seed: 4, config: SWARM_CONFIG });
    await w.run(async () => {
      const boards = typedClient(SwarmBoard, w.client);
      await boards.create("b", { budgetCents: 100, tasks: [{ id: "t", area: "x" }] });
      const board = boards.get("b", { region: "eu" });
      const first = await board.claim({ agent: "a", taskId: "t" }, { key: "a1", first: true });
      expect(first).toMatchObject({ won: true, fence: 1 });
      expect(await board.claim({ agent: "a", taskId: "t" }, { key: "a1" })).toEqual(first); // a retried claim is the same claim
      expect(await board.claimNext({ agent: "b" })).toEqual({ won: false, reason: "none" });
      await w.clock.sleep(LEASE_MS + 1000);
      expect(await board.claimNext({ agent: "b" })).toMatchObject({ won: true, fence: 2 });
      expect(await board.complete({ agent: "a", taskId: "t", fence: 1, refundCents: 50 })).toEqual({ accepted: false });
      const done = { agent: "b", taskId: "t", fence: 2, refundCents: 0 };
      expect(await board.complete(done)).toEqual({ accepted: true });
      expect(await board.complete(done)).toEqual({ accepted: true });
      const a = (await boards.admin("b").audit())!;
      expect(a.state.done.value()).toBe(1);
      expect(a.quantities.budget!.minted).toBe(100); // the fenced refund added nothing
    });
  });

  it("holds the budget while the leader moves under concurrent reservations", async () => {
    const w = new SimWorld(SwarmBoard.core, { seed: 9, config: SWARM_CONFIG });
    await w.run(async () => {
      const budgetCents = 5000;
      const boards = typedClient(SwarmBoard, w.client);
      await boards.create("b", { budgetCents, tasks: [] });
      let granted = 0;
      const agents = Array.from({ length: 40 }, async (_, i) => {
        for (let k = 0; k < 30; k++) {
          const r = await boards.get("b", { region: REGIONS[i % 5]! }).reserve({ cents: MAX_TURN_CENTS });
          granted += r.granted;
          await w.clock.sleep(50 + w.rand() * 100);
        }
      });
      for (const r of ["eu", "asia", "sa"]) {
        await w.clock.sleep(500);
        await boards.admin("b").moveLeader(r);
      }
      await Promise.all(agents);
      await w.clock.sleep(3000);
      expect(granted).toBeLessThanOrEqual(budgetCents);
      const a = (await boards.admin("b").audit())!;
      expect(auditBoard(a)).toMatchObject({ ok: true, netReservedCents: granted });
      expect([...w.nodes.values()].some((n) => n instanceof Leader)).toBe(true);
    });
  });
});
