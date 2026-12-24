/**
 * Deterministic-simulation tests: the whole runtime (directory, leader,
 * copies, router) on a virtual clock with seeded latency jitter.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { TicketSale, auditSale, type Sale } from "../examples/ticket-sale.js";
import { Register, checkLinearizable } from "./objects.js";
import type { Outcome } from "../src/core/node.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];

function leaderOf(w: SimWorld): Leader {
  const live = [...w.nodes.entries()].filter(([n, x]) => x instanceof Leader && (x as any).active && !(x as any).movedTo);
  expect(live.length).toBe(1);
  return live[0]![1] as Leader;
}

function liveCopies(w: SimWorld): Copy[] {
  return [...w.nodes.values()].filter((x): x is Copy => x instanceof Copy && !(x as any).retired && (x as any).ready);
}

/** Open-loop load: `rate` ops/s for `ms`, op chosen by `pick`, region by `region`. */
async function load(
  w: SimWorld,
  ms: number,
  rate: number,
  pick: (i: number) => { op: string; args: unknown },
  region: (i: number) => string,
  sink?: (i: number, out: Outcome, start: number, end: number, op: string, args: unknown) => void,
) {
  const tasks: Promise<void>[] = [];
  const end = w.clock.now() + ms;
  let i = 0;
  while (w.clock.now() < end) {
    const k = i++;
    const { op, args } = pick(k);
    const r = region(k);
    const start = w.clock.now();
    tasks.push(w.client.call(r, op, args).then((out) => sink?.(k, out, start, w.clock.now(), op, args)));
    await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
  }
  await Promise.all(tasks);
}

async function quiesce(w: SimWorld, ms = 3000) {
  await w.clock.sleep(ms);
}

function world(seed: number, def: any, opts: SimOptions = {}) {
  return new SimWorld(def, { seed, ...opts, config: { retireAfterMs: 60_000, ...opts.config } });
}

describe("ticket sale (escrow)", () => {
  it("sells exactly the tickets that exist, from every region, with no duplicates", async () => {
    const w = world(1, TicketSale);
    await w.run(async () => {
      await w.client.reset({ tickets: 300 });
      let ok = 0;
      let soldOut = 0;
      await load(w, 4000, 400, (i) => ({ op: "buy", args: { userId: `u${i}` } }), (i) => REGIONS[i % 5]!, (_i, out) => {
        if (out.ok && (out.value as any).ticketId !== undefined) ok++;
        else if (out.ok) soldOut++;
      });
      await quiesce(w);
      const a = (await w.client.audit())!;
      const audit = auditSale(a.state as Sale);
      expect(audit.ok).toBe(true);
      expect(audit.sold).toBe(ok);
      expect(audit.sold).toBe(300);
      // Conservation: every token is sold, pooled, or held in some copy's share.
      expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(a.minted);
      expect(soldOut).toBeGreaterThan(0);
      expect(liveCopies(w).length).toBeGreaterThan(1);
    });
  });

  it("never oversells under concurrent buys across regions (10 seeds)", async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const w = world(seed, TicketSale, { config: { escrow: { minChunk: 1 + (seed % 5) } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 50 + seed * 17 });
        // Warm up so copies exist, then a burst of simultaneous buys everywhere.
        await load(w, 1500, 100, (i) => ({ op: "stock", args: {} }), (i) => REGIONS[i % 5]!);
        const outs = await Promise.all(
          Array.from({ length: 1500 }, (_, i) => w.client.call(REGIONS[(i * 7) % 5]!, "buy", { userId: `s${seed}u${i}` })),
        );
        const won = outs.filter((o) => o.ok && (o.value as any).ticketId !== undefined).length;
        await quiesce(w);
        const a = (await w.client.audit())!;
        const audit = auditSale(a.state as Sale);
        expect(audit.ok, `seed ${seed}`).toBe(true);
        expect(audit.sold, `seed ${seed}`).toBe(won);
        expect(audit.sold).toBeLessThanOrEqual(50 + seed * 17);
        expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(a.minted);
      });
    }
  });

  it("addTickets (exclusive) mints new numbers that do not collide", async () => {
    const w = world(3, TicketSale);
    await w.run(async () => {
      await w.client.reset({ tickets: 20 });
      await load(w, 1000, 100, (i) => ({ op: "buy", args: { userId: `a${i}` } }), (i) => REGIONS[i % 5]!);
      const r = await w.client.call("eu", "addTickets", { n: 30 });
      expect(r.ok).toBe(true);
      await load(w, 1500, 100, (i) => ({ op: "buy", args: { userId: `b${i}` } }), (i) => REGIONS[i % 5]!);
      await quiesce(w);
      const audit = auditSale((await w.client.audit())!.state as Sale);
      expect(audit).toMatchObject({ ok: true, sold: 50 });
    });
  });
});

describe("reset", () => {
  it("concurrent resets mint the tickets once (no double pool)", async () => {
    const w = world(9, TicketSale);
    await w.run(async () => {
      await w.client.reset({ tickets: 100 });
      await load(w, 1000, 200, (i) => ({ op: "buy", args: { userId: `p${i}` } }), (i) => REGIONS[i % 5]!);
      await Promise.all([w.client.reset({ tickets: 10_000 }), w.client.reset({ tickets: 10_000 }), w.client.reset({ tickets: 10_000 })]);
      const stats = (await w.client.stats()).leader as any;
      expect(stats.minted).toBe(10_000);
      expect(stats.pool).toBe(10_000);
      expect(stats.summary.sold).toBe(0);
      await load(w, 1500, 200, (i) => ({ op: "buy", args: { userId: `q${i}` } }), (i) => REGIONS[i % 5]!);
      await quiesce(w);
      const a = (await w.client.audit())!;
      expect(a.minted).toBe(10_000);
      expect(auditSale(a.state as Sale).ok).toBe(true);
      expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + auditSale(a.state as Sale).sold).toBe(10_000);
    });
  });
});

describe("merges", () => {
  it("converge on every copy after quiescence", async () => {
    const w = world(7, TicketSale);
    await w.run(async () => {
      await w.client.reset({ tickets: 10 });
      let acked = 0;
      await load(w, 3000, 600, (i) => ({ op: "join", args: { userId: `j${i}` } }), (i) => REGIONS[i % 5]!, (_i, o) => {
        if (o.ok) acked++;
      });
      await quiesce(w);
      const copies = liveCopies(w);
      expect(copies.length).toBeGreaterThanOrEqual(5);
      const leaderJoined = TicketSale.summary!(leaderOf(w).state).joined;
      expect(leaderJoined).toBe(acked);
      for (const c of copies) expect(TicketSale.summary!(c.state).joined).toBe(acked);
    });
  });
});

describe("leader", () => {
  it("exclusive ops stay linearizable across repeated migrations with ops in flight", async () => {
    const w = world(11, Register);
    await w.run(async () => {
      await w.client.reset({});
      const history: any[] = [];
      const sink = (_i: number, out: Outcome, start: number, end: number, op: string, args: unknown) => {
        if (op === "like" || !out.ok) return;
        const v = out.value as { result: unknown; seq: number };
        history.push({ op, args, result: v.result, seq: v.seq, start, end });
      };
      const pick = (i: number) =>
        i % 3 === 0
          ? { op: "like", args: {} }
          : i % 3 === 1
            ? { op: "incr", args: {} }
            : { op: "cas", args: { expect: Math.floor(i / 3), next: i } };
      const running = load(w, 6000, 300, pick, (i) => REGIONS[i % 5]!, sink);
      for (const r of ["eu", "asia", "us-west", "sa", "us-east"]) {
        await w.clock.sleep(1000);
        await w.client.moveLeader(r);
      }
      await running;
      expect(history.length).toBeGreaterThan(1000);
      expect(checkLinearizable(history)).toBeNull();
      const events = (leaderOf(w) as any).events.all().filter((e: any) => e.kind === "leader_move");
      expect(events.length).toBe(5);
    });
  });

  it("moves toward where exclusive ops come from, not toward reads", async () => {
    const w = world(5, Register, { config: { leaderCooldownMs: 1000 } });
    await w.run(async () => {
      await w.client.reset({});
      // Heavy reads from sa, exclusive writes from asia.
      await Promise.all([
        load(w, 5000, 300, () => ({ op: "get", args: {} }), () => "sa"),
        load(w, 5000, 50, () => ({ op: "incr", args: {} }), () => "asia"),
      ]);
      expect(leaderOf(w).region).toBe("asia");
      expect(liveCopies(w).some((c) => c.region === "sa")).toBe(true);
    });
  });
});

describe("seeded randomized harness", () => {
  async function scenario(seed: number) {
    const w = new SimWorld(TicketSale, {
      seed,
      latency: { scale: [0.2, 1, 2][seed % 3] },
      config: { gossipMs: [20, 50, 100][seed % 3], escrow: { minChunk: 1 + (seed % 7) }, leaderCooldownMs: 1500 },
    });
    let won = 0;
    let added = 0;
    const result = await w.run(async () => {
      await w.client.reset({ tickets: 200 + 13 * seed });
      const mixes = ["stock", "join", "buy"];
      const running = load(
        w,
        5000,
        150 + (seed % 5) * 100,
        (i) => {
          const u = w.rand();
          if (u < 0.01) return { op: "addTickets", args: { n: 5 } };
          return { op: mixes[Math.floor(w.rand() * 3)]!, args: { userId: `r${i}` } };
        },
        () => REGIONS[Math.floor(w.rand() * w.rand() * 5)]!,
        (_i, out, _s, _e, op) => {
          if (op === "buy" && out.ok && (out.value as any).ticketId !== undefined) won++;
          if (op === "addTickets" && out.ok) added += 5;
        },
      );
      for (let k = 0; k < 2; k++) {
        await w.clock.sleep(1500 + w.rand() * 500);
        await w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!);
      }
      await running;
      await quiesce(w);
      return (await w.client.audit())!;
    });
    return { w, a: result, won, added };
  }

  it("holds every invariant on 20 random seeds", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 20); seed++) {
      const { a, won, added } = await scenario(seed);
      const audit = auditSale(a.state as Sale);
      expect(audit.ok, `seed ${seed}`).toBe(true);
      expect(audit.sold, `seed ${seed}`).toBe(won);
      expect((a.state as Sale).total, `seed ${seed}`).toBe(200 + 13 * seed + added);
      expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold, `seed ${seed}`).toBe(a.minted);
    }
  });

  it("is deterministic: the same seed replays the same run", async () => {
    const x = await scenario(4);
    const y = await scenario(4);
    expect(x.w.messages).toBe(y.w.messages);
    expect(JSON.stringify(x.a.state)).toBe(JSON.stringify(y.a.state));
  });
});
