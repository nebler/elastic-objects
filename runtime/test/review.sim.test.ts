/**
 * Adversarial tests added in review (REVIEW.md). Each one targets a race or
 * failure mode that the original suite did not exercise.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { TicketSale, auditSale, type Sale } from "../examples/ticket-sale.js";
import type { Outcome } from "../src/core/node.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];

function world(seed: number, opts: SimOptions = {}) {
  return new SimWorld(TicketSale, { seed, ...opts, config: { retireAfterMs: 60_000, ...opts.config } });
}

const liveLeaders = (w: SimWorld) =>
  [...w.nodes.values()].filter((x): x is Leader => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired);

const liveCopies = (w: SimWorld) =>
  [...w.nodes.values()].filter((x): x is Copy => x instanceof Copy && !(x as any).retired && (x as any).ready);

/** Open-loop load at `rate` ops/s for `ms`; returns when every op has answered. */
async function load(
  w: SimWorld,
  ms: number,
  rate: number,
  pick: (i: number) => { op: string; args: unknown },
  region: (i: number) => string,
  sink?: (out: Outcome, op: string, args: any) => void,
) {
  const tasks: Promise<void>[] = [];
  const end = w.clock.now() + ms;
  let i = 0;
  while (w.clock.now() < end) {
    const { op, args } = pick(i);
    const r = region(i++);
    tasks.push(w.client.call(r, op, args).then((out) => sink?.(out, op, args)));
    await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
  }
  await Promise.all(tasks);
}

/** Token numbers held in more than one place (pool, a share, a pending return, sold). */
function tokensInTwoPlaces(w: SimWorld, state: Sale): string[] {
  const owner = new Map<number, string>();
  const out: string[] = [];
  const own = (t: number, who: string) => {
    if (owner.has(t)) out.push(`${t}: ${owner.get(t)} and ${who}`);
    else owner.set(t, who);
  };
  const ranges = (rs: [number, number][], who: string) => {
    for (const [lo, hi] of rs) for (let t = lo; t < hi; t++) own(t, who);
  };
  const leader = liveLeaders(w)[0] as any;
  ranges(leader.pool.ranges, "pool");
  for (const n of w.nodes.values()) {
    if (!(n instanceof Copy)) continue;
    ranges((n as any).share.ranges, `share ${n.name}`);
    // A return the leader already applied but has not acknowledged yet is in
    // the pool; the copy's resend of it will be ignored.
    // The same holds for everything a finished copy resends: the leader has
    // settled its accounts and forgotten it, and only the last reply was lost.
    if (!leader.copies.has(n.name) && !leader.unlisted.has(n.name)) continue;
    const applied: number[] = leader.returnsApplied.get(n.name) ?? [];
    for (const r of (n as any).returning) if (!applied.includes(r.seq)) ranges(r.ranges, `returning ${n.name}`);
  }
  for (const [t] of Object.values(state.sales)) own(t, "sold");
  return out;
}

/** Every acknowledged sale must be in the final state, under the same buyer. */
function lostSales(state: Sale, acked: Map<number, string>): number {
  const byTicket = new Map(Object.values(state.sales).map(([t, u]) => [t, u]));
  let lost = 0;
  for (const [t, u] of acked) if (byTicket.get(t) !== u) lost++;
  return lost;
}

describe("review: handoff", () => {
  it("merges still converge when the leader moves while a copy is idle and behind", async () => {
    for (let seed = 1; seed <= 5; seed++) {
      const w = world(seed);
      await w.run(async () => {
        await w.client.reset({ tickets: 10 });
        let acked = 0;
        await load(w, 2000, 400, (i) => ({ op: "join", args: { userId: `j${i}` } }), (i) => REGIONS[i % 5]!, (o) => {
          if (o.ok) acked++;
        });
        // Copies go idle (1 s heartbeats). Move the leader before they catch up,
        // with no writes during the move, so the handoff tail is empty.
        await w.clock.sleep(300);
        await w.client.moveLeader("eu");
        await w.clock.sleep(4000);
        const [leader] = liveLeaders(w);
        expect(TicketSale.summary!(leader!.state).joined, `seed ${seed} leader`).toBe(acked);
        for (const c of liveCopies(w)) expect(TicketSale.summary!(c.state).joined, `seed ${seed} ${c.name}`).toBe(acked);
      });
    }
  });

  it("a reset during a handoff leaves no live leader in the old epoch", async () => {
    for (const delay of [0, 20, 40, 60, 80, 100, 120, 140, 160, 200, 250, 300]) {
      const w = world(3);
      await w.run(async () => {
        await w.client.reset({ tickets: 100 });
        await load(w, 1000, 100, (i) => ({ op: "buy", args: { userId: `a${i}` } }), (i) => REGIONS[i % 5]!);
        const oldLeader = (await w.client.topology(true))!.leader.name;
        const move = w.client.moveLeader("asia");
        await w.clock.sleep(delay);
        await w.client.reset({ tickets: 100 });
        await move;
        await w.clock.sleep(2000);
        const live = liveLeaders(w);
        expect(live.map((l) => l.name), `delay ${delay}`).toHaveLength(1);
        // A router with a stale topology still calls the old leader: that must
        // not sell a ticket in the dead epoch.
        const out = (await w.net.call("us-east", oldLeader, "op", { op: "buy", args: { userId: "stale" }, origin: "us-east" })) as Outcome;
        expect(out.ok && (out.value as any).ticketId !== undefined, `delay ${delay}: stale sale acknowledged`).toBe(false);
      });
    }
  });

  it("no acknowledged sale is lost when the leader moves repeatedly during a sell-out", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const w = world(seed, { config: { escrow: { minChunk: 1 + (seed % 4) } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 400 });
        const acked = new Map<number, string>();
        const running = load(w, 5000, 250, (i) => ({ op: "buy", args: { userId: `m${seed}-${i}` } }), (i) => REGIONS[(i * 3) % 5]!, (o, _op, a) => {
          if (o.ok && (o.value as any).ticketId !== undefined) acked.set((o.value as any).ticketId, a.userId);
        });
        for (const r of ["eu", "asia", "sa", "us-west", "us-east"]) {
          await w.clock.sleep(700);
          await w.client.moveLeader(r);
        }
        await running;
        await w.clock.sleep(3000);
        const a = (await w.client.audit())!;
        const audit = auditSale(a.state as Sale);
        expect(audit.ok, `seed ${seed}`).toBe(true);
        expect(lostSales(a.state as Sale, acked), `seed ${seed}`).toBe(0);
        expect(audit.sold, `seed ${seed}`).toBe(acked.size);
        expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold, `seed ${seed}`).toBe(a.minted);
      });
    }
  });
});

describe("review: copies", () => {
  it("a newly spawned copy is never told to retire before the leader lists it", async () => {
    for (let seed = 1; seed <= 6; seed++) {
      // Far regions + slow links: the copy's first gossip can beat the init reply.
      const w = world(seed, { latency: { scale: 2 }, config: { gossipMs: 20 } });
      await w.run(async () => {
        await w.client.reset({ tickets: 100 });
        await load(w, 3000, 200, () => ({ op: "stock", args: {} }), (i) => REGIONS[i % 5]!);
        const leader = liveLeaders(w)[0]!;
        const listed = [...(leader as any).copies.keys()] as string[];
        const dead = listed.filter((n) => (w.nodes.get(n) as any).retired);
        expect(dead, `seed ${seed}: listed but retired`).toEqual([]);
      });
    }
  });

  it("retiring copies mid-sale (scale-down during borrows) loses no sale and no token", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const w = world(seed, { config: { retireAfterMs: 300, controlMs: 100, escrow: { minChunk: 2 } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 300 });
        const acked = new Map<number, string>();
        const sink = (o: Outcome, _op: string, a: any) => {
          if (o.ok && (o.value as any).ticketId !== undefined) acked.set((o.value as any).ticketId, a.userId);
        };
        // Bursts that hop between regions, so copies spawn, borrow and retire.
        for (let k = 0; k < 8; k++) {
          const r = REGIONS[(k * 2 + seed) % 5]!;
          await load(w, 600, 150, (i) => ({ op: "buy", args: { userId: `r${seed}-${k}-${i}` } }), () => r, sink);
        }
        await w.clock.sleep(3000);
        const a = (await w.client.audit())!;
        const audit = auditSale(a.state as Sale);
        expect(audit.ok, `seed ${seed}`).toBe(true);
        expect(lostSales(a.state as Sale, acked), `seed ${seed}`).toBe(0);
        expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold, `seed ${seed}`).toBe(a.minted);
      });
    }
  });
});

describe("review: lost messages", () => {
  it("never oversells when gossip replies are lost after the leader applied them", async () => {
    for (let seed = 1; seed <= 6; seed++) {
      let w!: SimWorld;
      w = world(seed, {
        config: { escrow: { minChunk: 20 } },
        // Lose 20% of gossip replies that carry returned tokens.
        fault: (m) => (m.method === "gossip" && (m.args as any)?.returned?.length && w.rand() < 0.2 ? "reply" : null),
      });
      await w.run(async () => {
        await w.client.reset({ tickets: 2000 });
        const acked = new Map<number, string>();
        const sink = (o: Outcome, _op: string, a: any) => {
          if (o.ok && (o.value as any).ticketId !== undefined) acked.set((o.value as any).ticketId, a.userId);
        };
        // Busy then quiet, twice: copies borrow big, then hand the excess back.
        for (let k = 0; k < 2; k++) {
          await load(w, 1500, 300, (i) => ({ op: "buy", args: { userId: `l${seed}-${k}-${i}` } }), (i) => REGIONS[i % 5]!, sink);
          await w.clock.sleep(3000);
        }
        await load(w, 4000, 600, (i) => ({ op: "buy", args: { userId: `z${seed}-${i}` } }), (i) => REGIONS[i % 5]!, sink);
        await w.clock.sleep(3000);
        const a = (await w.client.audit())!;
        const audit = auditSale(a.state as Sale);
        expect(audit.duplicateTickets, `seed ${seed}`).toBe(0);
        expect(audit.ok, `seed ${seed}`).toBe(true);
        expect(lostSales(a.state as Sale, acked), `seed ${seed}`).toBe(0);
      });
    }
  });

  it("does not re-run a non-idempotent op when only its reply was lost", async () => {
    let w!: SimWorld;
    let dropped = 0;
    w = world(2, {
      // Lose the reply of the first two client → node "op" calls for addTickets.
      fault: (m) => (m.method === "op" && (m.args as any)?.op === "addTickets" && dropped++ < 1 ? "reply" : null),
    });
    await w.run(async () => {
      await w.client.reset({ tickets: 10 });
      const out = await w.client.call("us-east", "addTickets", { n: 5 });
      await w.clock.sleep(500);
      const a = (await w.client.audit())!;
      // Either the caller is told it failed and it ran once, or it succeeded once.
      // Running twice (15 + 5 + 5 = 20) while answering once is the bug.
      const total = (a.state as Sale).total;
      if (out.ok) expect(total).toBe(15);
      else expect([10, 15]).toContain(total);
      expect(a.minted).toBe(total);
    });
  });
});

describe("review: randomized harness with lost messages", () => {
  // Data-path messages only. Losing a handoff message (prepare / activate) or
  // a reset is a known, unfixed gap: see REVIEW.md.
  const LOSSY = new Set(["op", "gossip", "borrow", "release", "flush"]);

  it("holds no-oversell, no-duplicate and no-lost-ack with 3% of data messages lost", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 12); seed++) {
      let w!: SimWorld;
      let auditing = false;
      w = new SimWorld(TicketSale, {
        seed,
        latency: { scale: [0.5, 1, 2][seed % 3] },
        config: { gossipMs: [20, 50, 100][seed % 3], escrow: { minChunk: 1 + (seed % 7) }, leaderCooldownMs: 1500, retireAfterMs: 1500 },
        fault: (m) => {
          if (auditing || !LOSSY.has(m.method)) return null;
          const u = w.rand();
          return u < 0.015 ? "request" : u < 0.03 ? "reply" : null;
        },
      });
      const acked = new Map<number, string>();
      let added = 0;
      const a = await w.run(async () => {
        await w.client.reset({ tickets: 150 + 11 * seed });
        const running = load(
          w,
          5000,
          150 + (seed % 4) * 100,
          (i) => (w.rand() < 0.01 ? { op: "addTickets", args: { n: 5 } } : { op: ["stock", "join", "buy"][Math.floor(w.rand() * 3)]!, args: { userId: `f${seed}-${i}` } }),
          () => REGIONS[Math.floor(w.rand() * w.rand() * 5)]!,
          (o, op, args) => {
            if (op === "buy" && o.ok && (o.value as any).ticketId !== undefined) acked.set((o.value as any).ticketId, args.userId);
            if (op === "addTickets" && o.ok) added += 5;
          },
        );
        for (let k = 0; k < 2; k++) {
          await w.clock.sleep(1500 + w.rand() * 500);
          await w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!);
        }
        await running;
        await w.clock.sleep(3000);
        auditing = true;
        await w.client.audit(); // first flush delivers queued returns
        await w.clock.sleep(500);
        return (await w.client.audit())!;
      });
      const s = a.state as Sale;
      const audit = auditSale(s);
      expect(audit.duplicateTickets, `seed ${seed}`).toBe(0);
      expect(audit.invalidTickets, `seed ${seed}`).toBe(0);
      expect(audit.sold, `seed ${seed}`).toBeLessThanOrEqual(a.minted);
      expect(lostSales(s, acked), `seed ${seed}`).toBe(0);
      // Lost replies may hide a mint or a sale from the caller, never the reverse.
      expect(s.total, `seed ${seed}`).toBeGreaterThanOrEqual(150 + 11 * seed + added);
      // Tokens may leak (undersell) but never sit in two places. Checked on
      // the nodes directly: audit() reads shares and pool at different times.
      expect(tokensInTwoPlaces(w, s), `seed ${seed}`).toEqual([]);
    }
  });
});

describe("review: lost handoff messages", () => {
  it("a lost activate request or reply neither wedges the leader nor makes two", async () => {
    for (const kind of ["request", "reply"] as const) {
      let w!: SimWorld;
      let lost = 0;
      w = world(4, { fault: (m) => (m.method === "activate" && lost++ < 2 ? kind : null) });
      await w.run(async () => {
        await w.client.reset({ tickets: 50 });
        await w.client.moveLeader("eu");
        const out = await w.client.call("asia", "addTickets", { n: 5 });
        expect(out.ok, kind).toBe(true);
        expect(liveLeaders(w).map((l) => l.region), kind).toEqual(["eu"]);
      }, 30_000);
    }
  });
});

describe("review: handoff with a trimmed log", () => {
  it("keeps every acknowledged sale when the delta log is trimmed during the pre-copy", async () => {
    // No copies (so all sales land on the leader), cheap ops, and a slow link
    // to the new leader: more than 4000 log entries arrive during one pre-copy.
    const w = world(6, {
      latency: { scale: 3 },
      config: { spawnOpsPerSec: 1e9, cpuMs: { escrow: 0.0001 }, maxQueueMs: 1e6 },
    });
    await w.run(async () => {
      await w.client.reset({ tickets: 10_000 });
      await w.client.topology(true);
      const move = w.client.moveLeader("asia");
      await w.clock.sleep(15); // the prepare message is now on its way to asia
      const acked = new Map<number, string>();
      await Promise.all(
        Array.from({ length: 5000 }, (_, i) =>
          w.client.call("us-east", "buy", { userId: `t${i}` }).then((o) => {
            if (o.ok && (o.value as any).ticketId !== undefined) acked.set((o.value as any).ticketId, `t${i}`);
          }),
        ),
      );
      await move;
      await w.clock.sleep(1000);
      expect(acked.size).toBe(5000);
      const [leader] = liveLeaders(w);
      expect(leader!.region).toBe("asia");
      expect(lostSales(leader!.state as Sale, acked)).toBe(0);
    });
  });
});
