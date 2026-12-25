import { afterEach, describe, expect, it, vi } from "vitest";
import { names } from "../build/src/core/node.js";
import { QuorumStorage } from "../build/src/core/quorum.js";
import { SimWorld } from "../build/src/core/sim.js";
import { Vault } from "../build/src/core/vault.js";
import { stress } from "../src/stress.js";
import { Budget, REGIONS, Witness, type World, failover, finalState, world } from "../src/world.js";

const SEEDS = Number(process.env.SEEDS ?? 6);
const FROM = Number(process.env.FROM ?? 1);
const seeds = Array.from({ length: SEEDS }, (_, i) => FROM + i);

/** Calls from every region for `ms`. */
async function traffic(w: World, x: Witness, ms: number, regions = REGIONS, ops = ["spend", "spend", "bump", "hit", "refuse", "look"]) {
  const end = w.clock.now() + ms;
  for (let i = 0; w.clock.now() < end; i++) {
    void x.call(regions[i % regions.length]!, ops[Math.floor(w.rand() * ops.length)]!);
    await w.clock.sleep(15);
  }
}
const heal = async (w: World) => (w.cut.clear(), await w.clock.sleep(20_000));

afterEach(() => vi.restoreAllMocks());

describe("a lost leader", () => {
  it("its region is cut off: exclusive calls resume elsewhere, and nothing acknowledged is lost", async () => {
    for (const seed of seeds) {
      const w = world(seed);
      await w.run(async () => {
        const x = new Witness(w);
        void x.watch();
        await w.client.create({ units: 3000 });
        await traffic(w, x, 4000);
        expect(w.leader().region).toBe("us-east");
        w.cut.add("us-east");
        const t0 = w.clock.now();
        const others = REGIONS.slice(1);
        await traffic(w, x, 9000, REGIONS);
        const before = x.acked.bump!;
        await traffic(w, x, 2000, others);
        expect(x.acked.bump! - before, `seed ${seed}: exclusive calls after ${w.clock.now() - t0} ms`).toBeGreaterThan(10);
        expect(w.leader().region).not.toBe("us-east");
        await heal(w);
        expect(w.leaders()).toHaveLength(1);
        await x.finish(3000);
        expect(x.problems, `seed ${seed}`).toEqual([]);
      });
    }
  });

  it("its region is destroyed, with its disks and the directory: the object goes on, also for a router that never met it", async () => {
    const w = world(4, { failover: failover({ witnessCopies: true }) });
    await w.run(async () => {
      const x = new Witness(w);
      await w.client.create({ units: 3000 });
      await traffic(w, x, 4000);
      await w.clock.sleep(500);
      w.destroyRegion("us-east");
      await w.clock.sleep(15_000);
      const fresh = w.fresh("eu");
      expect((await fresh.call("eu", "bump", { id: "new" })).ok).toBe(true);
      (w as any).client = fresh;
      const { state } = await x.finish(3000);
      expect(state.spends.length).toBeGreaterThan(50);
      expect(x.problems).toEqual([]);
    });
  });

  it("an object that sleeps is moved by the call that finds its leader gone", async () => {
    const w = world(2);
    await w.run(async () => {
      await w.client.create({ units: 10 });
      expect((await w.call("eu", "bump", "a")).ok).toBe(true);
      await w.clock.sleep(20_000);
      const [m, r, t] = [w.messages, w.storage.rows, w.ticks];
      await w.clock.sleep(3_600_000);
      expect([w.messages, w.storage.rows, w.ticks], "an idle object sends, writes and runs nothing").toEqual([m, r, t]);
      w.cut.add("us-east");
      const t0 = w.clock.now();
      let out;
      do (out = await w.call("eu", "bump", `b${w.clock.now()}`, { timeoutMs: 1500 })), await w.clock.sleep(50);
      while (!out.ok && w.clock.now() < t0 + 20_000);
      expect(out.ok).toBe(true);
      expect(w.clock.now() - t0).toBeLessThan(5000);
    }, 1e8);
  });

  it("without a majority nobody serves, and nothing goes wrong", async () => {
    const w = world(3);
    await w.run(async () => {
      const x = new Witness(w);
      void x.watch();
      await w.client.create({ units: 3000 });
      await traffic(w, x, 3000);
      w.cut.add("us-east").add("eu");
      await w.clock.sleep(4000);
      const before = x.acked.bump!;
      await traffic(w, x, 6000);
      expect(x.acked.bump).toBe(before);
      await heal(w);
      expect((await x.call("sa", "bump")).ok).toBe(true);
      await x.finish(3000);
      expect(x.problems).toEqual([]);
    });
  });

  it("a vault that was cut off does not disturb the leader when it is back", async () => {
    const w = world(5, { leaderMinOpsPerSec: 1e9 });
    await w.run(async () => {
      const x = new Witness(w);
      await w.client.create({ units: 3000 });
      await traffic(w, x, 2000);
      const { name } = w.leader();
      w.cut.add("eu");
      await traffic(w, x, 12_000, ["us-east", "us-west"]);
      w.cut.clear();
      await traffic(w, x, 6000);
      expect(w.leader().name).toBe(name);
      const eu = w.nodes.get("Budget/vault/eu") as any;
      const us = w.nodes.get("Budget/vault/us-east") as any;
      await w.clock.sleep(1000);
      expect([...eu.logs.get("leader").kv]).toEqual([...us.logs.get("leader").kv]);
    });
  });

  it("a planned move needs no lease to run out", async () => {
    const w = world(6, { leaderMinOpsPerSec: 1e9 });
    await w.run(async () => {
      const x = new Witness(w);
      void x.watch();
      await w.client.create({ units: 3000 });
      const run = traffic(w, x, 8000);
      const paused: number[] = [];
      for (const r of ["eu", "asia", "us-west", "us-east"]) {
        await w.clock.sleep(1500);
        await w.client.moveLeader(r);
        expect(w.leader().region).toBe(r);
      }
      await run;
      await w.clock.sleep(5000);
      for (const e of (w.leader() as any).events.all()) if (/paused (\d+)/.test(e.detail)) paused.push(Number(/paused (\d+)/.exec(e.detail)![1]));
      expect(Math.max(...paused)).toBeLessThan(1500);
      await x.finish(3000);
      expect(x.problems).toEqual([]);
    });
  });
});

describe("a lost copy", () => {
  /** A copy is lost for good right after it has sold. What happens to its units? */
  async function lose(witnessCopies: boolean) {
    const w = world(8, { failover: failover({ witnessCopies }), gossipMs: 400, escrow: { minChunk: 30 } });
    return w.run(async () => {
      const x = new Witness(w);
      await w.client.create({ units: 500 });
      await traffic(w, x, 4000, ["asia"], ["spend"]);
      const c = w.copies("asia")[0]!;
      const held = c.share().count;
      expect(held).toBeGreaterThan(5);
      w.dead.add(c.name);
      w.crash(c.name);
      await w.clock.sleep(15_000);
      const all = Array.from({ length: 700 }, () => x.call("eu", "spend"));
      await Promise.all(all);
      const a = await x.finish(500);
      return { x, ...a, held };
    });
  }

  it("with its journal in the vaults: every sale it acknowledged is there, and every other unit is sold again", async () => {
    const { x, state } = await lose(true);
    expect(x.problems).toEqual([]);
    expect(state.spends).toHaveLength(500);
  });

  it("without: its units stay out of reach, and its last sales are unknown", async () => {
    const { x, held, state } = await lose(false);
    expect(state.spends.length).toBeLessThanOrEqual(500 - held);
    expect(x.problems.some((p) => p.includes("missing Budget/1/copy/asia"))).toBe(true);
  });
});

describe("random faults", () => {
  it("cuts, crashes, lost, late and repeated messages, clocks at the edge of the bound", async () => {
    for (const seed of seeds) expect((await stress({ seed })).x.problems, `seed ${seed}`).toEqual([]);
  });
  it("the same with witnessed copies, one of which is lost for good", async () => {
    for (const seed of seeds) expect((await stress({ seed, witnessCopies: true, lose: true })).x.problems, `seed ${seed}`).toEqual([]);
  });
});

describe("what the promises rest on", () => {
  /**
   * The leader's region is cut off, and its clock runs at `rate`. Its own region goes on
   * asking it, but writes nothing: an answer that follows a write waits for the majority, which hides the old leader.
   */
  async function slowClock(rate: number) {
    const w = world(9, { leaderMinOpsPerSec: 1e9, spawnOpsPerSec: 1e9 }, { clockRate: (n) => (names.regionOf(n) === "us-east" ? rate : 1) });
    return w.run(async () => {
      const x = new Witness(w, 1);
      void x.watch();
      await w.client.create({ units: 3000 });
      await traffic(w, x, 3000);
      await w.clock.sleep(1000);
      w.cut.add("us-east");
      void traffic(w, x, 12_000, ["us-east"], ["refuse", "look"]);
      await traffic(w, x, 12_000, ["us-west", "eu"], ["bump", "spend"]);
      await heal(w);
      await x.finish(3000);
      return x.problems;
    });
  }

  it("clocks within the bound: no stale answer", async () => {
    expect(await slowClock(0.95)).toEqual([]);
  });

  it("a clock slower than the bound: the old leader gives stale refusals and reads, but still no write is lost or doubled", async () => {
    const problems = await slowClock(0.3);
    const stale = (p: string) => /^stale refusal|^read at|both hold a lease/.test(p);
    expect(problems.some((p) => p.startsWith("stale refusal"))).toBe(true);
    expect(problems.some((p) => p.startsWith("read at"))).toBe(true);
    expect(problems.some((p) => p.includes("both hold a lease"))).toBe(true);
    expect(problems.filter((p) => !stale(p))).toEqual([]);
  });

  /** Some seed must show a problem, or the checks above prove little. */
  async function caught(match: RegExp) {
    for (let seed = 1; seed <= 12; seed++) {
      const problems = await stress({ seed }).then(({ x }) => x.problems, (e) => [String(e)]);
      if (problems.some((p) => match.test(p))) return true;
    }
    return false;
  }

  it("the harness sees it if one vault is taken for a majority", async () => {
    const open = QuorumStorage.prototype.open;
    vi.spyOn(QuorumStorage.prototype, "open").mockImplementation(function (this: any) {
      this.majority = 1;
      return open.call(this);
    });
    expect(await caught(/lost|twice|back|sold/)).toBe(true);
  });

  it("the harness sees it if a vault takes rows from a leader that was replaced", async () => {
    const append = (Vault.prototype as any).append;
    vi.spyOn(Vault.prototype as any, "append").mockImplementation(async function (this: any, m: any) {
      const r = await append.call(this, m);
      return r.ok || r.need ? r : { ok: true, i: m.entries.at(-1)?.i ?? 0 };
    });
    expect(await caught(/lost|twice|back|sold/)).toBe(true);
  });
});

describe("found on the way, without failover", () => {
  let deaf = false;
  it("a keyed merge with first: true runs twice if the transport delivers it twice and the copy forwarded the first one", async () => {
    const w = new SimWorld(Budget.core, { seed: 1, fault: (m) => (deaf && m.method === "gossip" ? "request" : null), config: { spawnOpsPerSec: 0, retireAfterMs: 1e9 } });
    await w.run(async () => {
      await w.client.create({ units: 100 });
      await w.clock.sleep(1000);
      const copy = (await w.client.topology(true))!.copies.find((c) => c.region === "eu")!.name;
      const op = { op: "hit", args: { id: "x" }, origin: "eu", key: "x", first: true };
      deaf = true;
      w.crash(copy, 0); // it has to sync first, cannot, and forwards
      await w.net.call("eu", copy, "op", op);
      deaf = false;
      await w.clock.sleep(500);
      await w.net.call("eu", copy, "op", op);
      await w.clock.sleep(2000);
      expect(finalState((await w.client.audit())!.state).hits).toBe(2); // the defect: it should be 1
    });
  });
});
