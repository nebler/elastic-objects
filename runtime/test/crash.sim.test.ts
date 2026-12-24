/**
 * Crash and restart tests: any node may lose its memory at any instant. What
 * was acknowledged must survive, and at most one leader may serve.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { defineCore, serials } from "../src/core/define.js";
import { defineElastic } from "../src/core/elastic.js";
import { Tokens } from "../src/core/escrow.js";
import { log, quantity } from "../src/core/fields.js";
import { Journal, decode, encode } from "../src/core/journal.js";
import { Leader } from "../src/core/leader.js";
import type { Outcome } from "../src/core/node.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { TicketSale, auditSale, joined, released, sales } from "./sale.js";
import { Register, checkLinearizable } from "./objects.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const DIR = "TicketSale/dir/us-east";

const world = (seed: number, opts: SimOptions = {}, def: any = TicketSale) =>
  new SimWorld(def, { seed, ...opts, config: { retireAfterMs: 60_000, ...opts.config } });

const leaders = (w: SimWorld) =>
  [...w.nodes.values()].filter((x): x is Leader => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired);
/** Leaders that would run an op right now. */
const serving = (w: SimWorld) => leaders(w).filter((l) => !(l as any).gate);
const copies = (w: SimWorld) => [...w.nodes.values()].filter((x): x is Copy => x instanceof Copy && !(x as any).retired && (x as any).ready);
const held = (a: { pool: number; shares: Record<string, number> }) => a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0);

async function load(
  w: SimWorld,
  ms: number,
  rate: number,
  pick: (i: number) => { op: string; args: unknown },
  region: (i: number) => string,
  sink?: (out: Outcome, op: string, args: any, start: number) => void,
) {
  const tasks: Promise<void>[] = [];
  const end = w.clock.now() + ms;
  for (let i = 0; w.clock.now() < end; i++) {
    const { op, args } = pick(i);
    const start = w.clock.now();
    tasks.push(w.client.call(region(i), op, args).then((out) => sink?.(out, op, args, start)));
    await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
  }
  await Promise.all(tasks);
}

/** Records what clients were told, to compare with what survived. */
class Ledger {
  sales = new Map<number, string>();
  joins = 0;
  added = 0;
  twice = 0;
  sink = (o: Outcome, op: string, a: any) => {
    if (!o.ok) return;
    const ticket = (o.value as any)?.ticketId;
    if (op === "buy" && ticket !== undefined) {
      if (this.sales.has(ticket)) this.twice++;
      this.sales.set(ticket, a.userId);
    }
    if (op === "join") this.joins++;
    if (op === "addTickets") this.added += a.n;
  };
  lost(s: unknown) {
    const by = new Map(sales(s));
    return [...this.sales].filter(([t, u]) => by.get(t) !== u).length;
  }
}

/** Every promise the runtime makes about a sale, after things have settled. */
async function check(w: SimWorld, l: Ledger, tickets: number, label: string) {
  const a = (await w.client.audit())!;
  const s = a.state;
  const audit = auditSale(s);
  expect(a.consistent, `${label}: consistent`).toBe(true);
  expect(audit.ok, `${label}: ${JSON.stringify(audit)}`).toBe(true);
  expect(l.twice, `${label}: sold twice`).toBe(0);
  expect(l.lost(s), `${label}: lost sales`).toBe(0);
  expect(joined(s), `${label}: lost joins`).toBeGreaterThanOrEqual(l.joins);
  expect(released(s), `${label}: lost mint`).toBeGreaterThanOrEqual(tickets + l.added);
  // Exact: no token leaked and none is in two places.
  expect(held(a) + audit.sold, `${label}: conservation`).toBe(a.minted);
  expect(serving(w), `${label}: leaders`).toHaveLength(1);
  return { a, s, audit };
}

const buy = (tag: string) => (i: number) => ({ op: "buy", args: { userId: `${tag}${i}` } });
const everywhere = (i: number) => REGIONS[i % 5]!;

describe("crash: single node", () => {
  it("in-memory mode loses acknowledged sales, durable mode does not", async () => {
    for (const durable of [false, true]) {
      const w = world(1, { config: { durable, spawnOpsPerSec: 1e9 } });
      await w.run(async () => {
        await w.client.reset({ tickets: 100 });
        const l = new Ledger();
        await load(w, 500, 100, buy("a"), everywhere, l.sink);
        expect(l.sales.size).toBeGreaterThan(20);
        w.crash((await w.client.topology(true))!.leader.name, 0);
        await w.clock.sleep(500);
        if (durable) await check(w, l, 100, "durable");
        else expect(leaders(w)).toHaveLength(0);
      });
    }
  });

  it("a leader crash at any moment of a sell-out loses nothing (12 seeds)", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const w = world(seed, { config: { escrow: { minChunk: 1 + (seed % 4) } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 400 });
        const l = new Ledger();
        const running = load(w, 4000, 250, (i) => (i % 50 === 7 ? { op: "addTickets", args: { n: 3 } } : buy("c")(i)), everywhere, l.sink);
        for (let k = 0; k < 3; k++) {
          await w.clock.sleep(400 + w.rand() * 700);
          w.crash(leaders(w)[0]!.name, w.rand() * 400);
        }
        await running;
        await w.clock.sleep(4000);
        await check(w, l, 400, `seed ${seed}`);
      });
    }
  });

  it("a copy crash loses neither its share nor its unsent sales (12 seeds)", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      // Slow gossip: many acknowledged sales exist only on the copy.
      const w = world(seed, { config: { gossipMs: 200, escrow: { minChunk: 20 } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 1500 });
        const l = new Ledger();
        const running = load(w, 4000, 300, (i) => (i % 3 ? buy("d")(i) : { op: "join", args: {} }), everywhere, l.sink);
        let holding = 0;
        for (let k = 0; k < 6; k++) {
          await w.clock.sleep(500);
          const up = copies(w);
          if (!up.length) continue;
          const c = up[Math.floor(w.rand() * up.length)]!;
          if (c.share().count > 0 && (c as any).pendingCount > 0) holding++;
          w.crash(c.name, w.rand() * 300);
        }
        await running;
        expect(holding, `seed ${seed}: crashes that mattered`).toBeGreaterThan(0);
        await w.clock.sleep(4000);
        await check(w, l, 1500, `seed ${seed}`);
      });
    }
  });

  it("a restarted copy that resends settled token returns does not double the tokens", async () => {
    const w = world(4, { config: { escrow: { minChunk: 2 } } });
    await w.run(async () => {
      await w.client.reset({ tickets: 3000 });
      const l = new Ledger();
      await load(w, 2000, 300, buy("r"), () => "eu", l.sink);
      await w.clock.sleep(5000); // demand is gone: the copy hands its excess back, and hears it was received
      const eu = copies(w).find((c) => c.region === "eu")!;
      expect((leaders(w)[0] as any).returnFloor.get(eu.name)).toBeGreaterThan(1);
      expect((eu as any).returning).toEqual([]);
      w.crash(eu.name, 0); // idle copies write nothing, so on disk the returns are still owed
      expect(w.nodes.has(eu.name)).toBe(true);
      await w.clock.sleep(2000);
      await check(w, l, 3000, "floor");
    });
  });

  it("a restarted copy does not reuse the counter slots of its acknowledged ops", async () => {
    const w = world(2);
    await w.run(async () => {
      await w.client.reset({ tickets: 10 });
      const l = new Ledger();
      const join = () => ({ op: "join", args: {} });
      await load(w, 1500, 200, join, () => "eu", l.sink);
      await w.clock.sleep(1500); // everything gossiped: only the leader has the eu copy's count now
      const eu = copies(w).find((c) => c.region === "eu")!;
      eu.journal.checkpoint(); // as happens every so often: drops the delivered deltas from its disk
      await eu.journal.settled();
      w.crash(eu.name, 0);
      await load(w, 500, 200, join, () => "eu", l.sink);
      await w.clock.sleep(1500);
      expect(copies(w).find((c) => c.name === eu.name)!.state.queue[eu.name][1]).toBeGreaterThan(200);
      await check(w, l, 10, "slots");
    });
  });

  it("a directory crash forgets neither the topology nor the epoch", async () => {
    const w = world(3);
    await w.run(async () => {
      await w.client.reset({ tickets: 100 });
      await w.client.reset({ tickets: 100 });
      const before = (await w.client.topology(true))!;
      w.crash(DIR, 200);
      // The directory is not on the data path: routers go on with what they know.
      const out = await w.client.call("eu", "addTickets", { n: 5 });
      expect(out.ok).toBe(true);
      await w.clock.sleep(500);
      expect(await w.client.topology(true)).toMatchObject({ epoch: before.epoch, leader: before.leader });
      await w.client.reset({ tickets: 7 });
      expect((await w.client.topology(true))!.epoch).toBe(before.epoch + 1);
      await check(w, new Ledger(), 7, "directory");
    });
  });
});

describe("crash: borrowing", () => {
  it("a copy crashing between two borrows of one op leaks no tokens", async () => {
    // An op that takes many tokens borrows twice in a row when the first grant is too small.
    const Bulk = defineCore<{ taken: Record<string, number> }, { tickets: number }>({
      name: "Bulk",
      state: () => ({ taken: {} }),
      join: (a, b) => (Object.assign(a.taken, b.taken), a),
      read: { peek: () => 0 },
      escrow: {
        total: ({ tickets }) => tickets,
        ops: { take: { take: (a: { n: number }) => a.n, apply: (_s, _a, ts) => ({ result: ts, delta: { taken: Object.fromEntries(ts.map((t) => [t, 1])) } }), exhausted: () => null } },
      },
    });
    for (let at = 0; at <= 260; at += 5) {
      const w = world(3, { config: { escrow: { minChunk: 1 } } }, Bulk);
      await w.run(async () => {
        await w.client.reset({ tickets: 40 });
        await load(w, 1000, 50, () => ({ op: "peek", args: {} }), () => "eu");
        const eu = copies(w).find((c) => c.region === "eu")!;
        void w.client.call("eu", "take", { n: 28 });
        await w.clock.sleep(at);
        w.crash(eu.name, 50);
        await w.clock.sleep(3000);
        const a = (await w.client.audit())!;
        expect(held(a) + Object.keys(a.state.taken).length, `crash at ${at}`).toBe(40);
      });
    }
  });
});

describe("crash: everything", () => {
  it("all nodes losing their memory at once, repeatedly, loses nothing", async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const w = world(seed, { config: { escrow: { minChunk: 10 } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 1000 });
        const l = new Ledger();
        const running = load(w, 4000, 250, (i) => (i % 3 ? buy("e")(i) : { op: "join", args: {} }), everywhere, l.sink);
        for (let k = 0; k < 4; k++) {
          await w.clock.sleep(500 + w.rand() * 300);
          if (k === 2) void w.client.moveLeader("eu").catch(() => {});
          for (const name of [...w.nodes.keys()]) w.crash(name, w.rand() * 200);
        }
        await running;
        await w.clock.sleep(4000);
        await check(w, l, 1000, `seed ${seed}`);
      });
    }
  });
});

describe("crash: availability", () => {
  it("copies keep selling their share while the leader is down, and never claim a false sell-out", async () => {
    const w = world(3, { config: { escrow: { minChunk: 40 } } });
    await w.run(async () => {
      await w.client.reset({ tickets: 5000 });
      const l = new Ledger();
      await load(w, 1500, 100, buy("a"), everywhere, l.sink);
      const leader = leaders(w)[0]!.name;
      w.crash(leader);
      const before = l.sales.size;
      let soldOut = 0;
      let refused = 0;
      await load(w, 2000, 300, buy("b"), everywhere, (o, op, a) => {
        l.sink(o, op, a);
        if (!o.ok) refused++;
        else if ((o.value as any).soldOut) soldOut++;
      });
      expect(l.sales.size - before).toBeGreaterThan(100); // from the shares
      expect(refused).toBeGreaterThan(0); // once those ran out
      expect(soldOut).toBe(0);
      w.restart(leader);
      await w.clock.sleep(3000);
      await check(w, l, 5000, "availability");
    });
  });
});

describe("crash: fencing", () => {
  it("a leader that slept through a reset sells nothing when it comes back", async () => {
    // Every `retire` is lost, so only the leader's own check with the directory can stop it.
    const w = world(5, { fault: (m) => (m.method === "retire" ? "request" : null) });
    await w.run(async () => {
      await w.client.reset({ tickets: 100 });
      const old = leaders(w)[0]!.name;
      w.crash(old);
      await w.client.reset({ tickets: 100 });
      w.restart(old);
      // A router with a stale topology calls it at once, and again later.
      for (const wait of [0, 50, 1000]) {
        await w.clock.sleep(wait);
        const out = await w.net.call("us-east", old, "op", { op: "buy", args: { userId: "stale" }, origin: "us-east" });
        expect(out, `after ${wait} ms`).toMatchObject({ ok: false, reason: "retired" });
      }
      await check(w, new Ledger(), 100, "fence");
    });
  });
});

describe("crash: handoff", () => {
  it("old or new leader crashing at any point of a handoff leaves one leader and all sales", async () => {
    for (const victim of ["old", "new"] as const) {
      for (let at = 0; at <= 420; at += 15) {
        const label = `${victim} leader at ${at} ms`;
        const w = world(5);
        await w.run(async () => {
          await w.client.reset({ tickets: 2000 });
          const l = new Ledger();
          await load(w, 1000, 100, buy("p"), everywhere, l.sink);
          const from = leaders(w)[0]!.name;
          const to = `${from.split("/").slice(0, 3).join("/")}/asia/1`;
          const running = load(w, 1500, 200, (i) => (i % 10 ? buy("h")(i) : { op: "addTickets", args: { n: 1 } }), everywhere, l.sink);
          const move = w.client.moveLeader("asia").catch(() => {});
          let most = 0;
          const watch = (async () => {
            for (let t = 0; t < 1500; t += 5) {
              most = Math.max(most, serving(w).length);
              await w.clock.sleep(5);
            }
          })();
          await w.clock.sleep(at);
          const name = victim === "old" ? from : to;
          if (w.nodes.has(name)) w.crash(name, 100);
          await Promise.all([running, move, watch]);
          await w.clock.sleep(3000);
          // The old one seals itself a round trip after the new one starts, but it never serves in between.
          expect(most, label).toBeLessThanOrEqual(1);
          await check(w, l, 2000, label);
        }, 60_000);
      }
    }
  });

  it("exclusive ops stay linearizable across leader crashes and moves", async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const w = world(seed, {}, Register);
      await w.run(async () => {
        await w.client.reset({});
        const history: any[] = [];
        let unknown = 0;
        const running = load(w, 5000, 150, () => ({ op: "incr", args: {} }), everywhere, (o, op, args, start) => {
          if (o.ok) history.push({ op, args, ...(o.value as any), start, end: w.clock.now() });
          else unknown++;
        });
        for (const r of ["eu", "asia", "us-west"]) {
          await w.clock.sleep(600 + w.rand() * 300);
          w.crash(leaders(w)[0]!.name, w.rand() * 200);
          await w.clock.sleep(300);
          await w.client.moveLeader(r).catch(() => {});
        }
        await running;
        await w.clock.sleep(2000);
        // An op whose reply was lost may have run: it leaves a gap in seq. So
        // check order and real time, not a gapless replay.
        const last = (await w.client.call("eu", "incr", {})) as any;
        expect(last.ok, `seed ${seed}`).toBe(true);
        const v = history.map((h) => ({ ...h, op: "seen" }));
        for (const h of v) expect(h.result, `seed ${seed}: incr number ${h.seq}`).toBe(h.seq);
        expect(checkLinearizable(v.map((h) => ({ ...h, result: undefined }))), `seed ${seed}`).toBeNull();
        expect(last.value.result, `seed ${seed}`).toBeGreaterThan(history.length);
        expect(last.value.result, `seed ${seed}`).toBeLessThanOrEqual(history.length + unknown + 1);
      });
    }
  });
});

describe("crash: ack implies durable", () => {
  it("nothing leaves a node before the change it reveals is on disk", async () => {
    // Commits take 40 ms and the node dies right after answering, every time.
    const w = world(4, { storageMs: 40, config: { spawnOpsPerSec: 1e9 } });
    await w.run(async () => {
      await w.client.reset({ tickets: 500 });
      const l = new Ledger();
      const name = (await w.client.topology(true))!.leader.name;
      for (let k = 0; k < 40; k++) {
        // Crash at the very instant the first reply leaves, or at a random time.
        const calls = Array.from({ length: 5 }, (_, i) =>
          w.node(name).handle("op", { op: "buy", args: { userId: `k${k}-${i}` }, origin: "us-east" }).then((o) => {
            l.sink(o as Outcome, "buy", { userId: `k${k}-${i}` });
            if (i === 0 && !w.isDown(name)) w.crash(name);
          }),
        );
        void Promise.allSettled(calls);
        await w.clock.sleep(w.rand() * 90);
        if (!w.isDown(name)) w.crash(name);
        w.restart(name);
        await w.clock.sleep(100);
      }
      expect(l.sales.size).toBeGreaterThan(20);
      await check(w, l, 500, "ack");
    });
  });

  it("a failed storage write acknowledges nothing and restarts the node", async () => {
    const w = world(6, { config: { spawnOpsPerSec: 1e9 } });
    await w.run(async () => {
      await w.client.reset({ tickets: 50 });
      const l = new Ledger();
      const name = leaders(w)[0]!.name;
      await load(w, 200, 100, buy("w"), () => "us-east", l.sink);
      const storage = (w.node(name) as any).journal.storage;
      storage.write = async () => {
        throw new Error("disk full");
      };
      const out = await w.client.call("us-east", "buy", { userId: "x" });
      expect(out.ok).toBe(false);
      await w.clock.sleep(500);
      expect(w.crashes).toBe(1);
      const { audit } = await check(w, l, 50, "failed write");
      expect(audit.sold).toBe(l.sales.size);
    });
  });
});

describe("control-plane messages (REVIEW #9)", () => {
  const lossy = (seed: number, methods: string[], p: number, opts: SimOptions = {}) => {
    let w!: SimWorld;
    w = world(seed, {
      ...opts,
      fault: (m) => {
        if (!methods.includes(m.method) || w.rand() >= p) return null;
        return w.rand() < 0.5 ? "request" : "reply";
      },
    });
    return w;
  };

  it("a lost setTopology is resent, so routers find the new leader", async () => {
    let w!: SimWorld;
    let lose = 0;
    w = world(1, { fault: (m) => (m.method === "setTopology" && lose-- > 0 ? "request" : null) });
    await w.run(async () => {
      await w.client.reset({ tickets: 10 });
      lose = 3;
      await w.client.moveLeader("eu");
      expect((await w.client.topology(true))!.leader.region).toBe("us-east"); // stale for now
      await w.clock.sleep(1000);
      expect((await w.client.topology(true))!.leader.region).toBe("eu");
    });
  });

  it("a lost retire is resent, so a reset leaves no leader or copy of the old epoch selling", async () => {
    let w!: SimWorld;
    let lose = 0;
    w = world(2, { fault: (m) => (m.method === "retire" && lose-- > 0 ? "request" : null) });
    await w.run(async () => {
      await w.client.reset({ tickets: 1000 });
      await load(w, 1000, 200, buy("o"), everywhere);
      const old = leaders(w)[0]!.name;
      const oldCopies = copies(w).map((c) => c.name);
      expect(oldCopies.length).toBeGreaterThan(1);
      lose = 8;
      await w.client.reset({ tickets: 50 });
      await w.clock.sleep(3000);
      expect(leaders(w).map((l) => l.name)).not.toContain(old);
      for (const name of [old, ...oldCopies]) {
        const out = (await w.net.call("us-east", name, "op", { op: "buy", args: { userId: "late" }, origin: "eu" })) as Outcome;
        expect(out, name).toMatchObject({ ok: false, reason: "retired" });
      }
    });
  });

  it("a reset completes although most control messages are lost, and mints once", async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const w = lossy(seed, ["init", "retire", "setTopology"], 0.5);
      await w.run(async () => {
        const l = new Ledger();
        await w.client.reset({ tickets: 77 });
        await w.client.reset({ tickets: 60 });
        await load(w, 1500, 150, buy("i"), everywhere, l.sink);
        await w.clock.sleep(3000);
        const { a } = await check(w, l, 60, `seed ${seed}`);
        expect(a.minted, `seed ${seed}`).toBe(60);
      });
    }
  });

  it("a directory crash during a reset still finishes the reset", async () => {
    for (let at = 0; at <= 60; at += 4) {
      const w = world(3);
      await w.run(async () => {
        await w.client.reset({ tickets: 10 });
        const reset = w.client.reset({ tickets: 20 }).catch(() => {});
        await w.clock.sleep(at);
        w.crash(DIR, 100);
        await reset;
        await w.clock.sleep(2000);
        const a = (await w.client.audit())!;
        // The client was told nothing, so either sale is fine, but it must be whole.
        expect([10, 20], `at ${at}`).toContain(a.minted);
        expect(serving(w), `at ${at}`).toHaveLength(1);
        expect((await w.client.call("eu", "buy", { userId: "z" })).ok, `at ${at}`).toBe(true);
      });
    }
  });
});

describe("audit (REVIEW #11)", () => {
  it("conserves tokens exactly while the sale is running", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const w = world(seed, { config: { gossipMs: 20, retireAfterMs: 400, escrow: { minChunk: 1 + seed } } });
      await w.run(async () => {
        await w.client.reset({ tickets: 1200 });
        const running = load(w, 4000, 300, buy("a"), (i) => REGIONS[Math.floor(w.clock.now() / 700 + i / 40) % 5]!);
        let moved = 0;
        for (let k = 0; k < 12; k++) {
          await w.clock.sleep(150 + w.rand() * 100);
          const a = (await w.client.audit())!;
          moved += a.inTransit;
          expect(a.consistent).toBe(true);
          expect(held(a) + auditSale(a.state).sold, `seed ${seed} audit ${k}`).toBe(a.minted);
        }
        await running;
      });
    }
  });

  it("says so when a copy cannot be reached", async () => {
    const w = world(1);
    await w.run(async () => {
      await w.client.reset({ tickets: 200 });
      await load(w, 1500, 200, buy("a"), everywhere);
      const c = copies(w)[0]!.name;
      w.crash(c);
      const a = (await w.client.audit())!;
      expect(a).toMatchObject({ consistent: false, missing: [c] });
      expect(held(a) + auditSale(a.state).sold).toBeLessThanOrEqual(a.minted);
      w.restart(c);
      await w.clock.sleep(500);
      expect((await w.client.audit())!.consistent).toBe(true);
    });
  });
});

describe("fresh exclusive ops (REVIEW #10)", () => {
  const { core: Counted } = defineElastic({
    name: "Counted",
    state: { stock: quantity(), sales: log<{ ticketId: number }>() },
    create: (s, { tickets }: { tickets: number }) => s.stock.put(tickets),
    methods: ({ merge, exclusive }) => ({
      buy: merge((s) => {
        const t = s.stock.take(1);
        if (t) s.sales.append({ ticketId: t.first });
        return { ticketId: t?.first };
      }),
      stale: exclusive((s) => ({ sold: s.sales.peekSize() })),
      exact: exclusive({ sees: "acknowledged" }, (s) => ({ sold: s.sales.value().length })),
    }),
  });

  it("sees every sale acknowledged before the call; a plain exclusive op may not", async () => {
    const w = world(1, { config: { gossipMs: 400 } }, Counted);
    let behind = 0;
    await w.run(async () => {
      await w.client.reset({ tickets: 5000 });
      const l = new Ledger();
      const running = load(w, 4000, 300, buy("f"), everywhere, l.sink);
      await w.clock.sleep(1500);
      for (let k = 0; k < 8; k++) {
        await w.clock.sleep(200);
        let before = l.sales.size;
        const stale = (await w.client.call("us-east", "stale", {})) as any;
        if (stale.value.sold < before) behind++;
        before = l.sales.size;
        const exact = (await w.client.call("us-east", "exact", {})) as any;
        expect(exact.value.sold).toBeGreaterThanOrEqual(before);
      }
      await running;
      w.crash(copies(w)[0]!.name);
      expect(await w.client.call("us-east", "exact", {})).toMatchObject({ ok: false, reason: "error" });
    });
    expect(behind).toBeGreaterThan(0);
  });

  it("rejects a `fresh` op that is not exclusive", () => {
    expect(() => defineCore({ ...Register.spec, fresh: ["like"] })).toThrow(/not exclusive/);
  });
});

describe("randomized crashes and losses", () => {
  /** `crashing` picks what may crash; every internal message may be lost. */
  async function scenario(seed: number, loss: number) {
    let w!: SimWorld;
    let calm = false;
    w = new SimWorld(TicketSale, {
      seed,
      latency: { scale: [0.3, 1, 2][seed % 3] },
      storageMs: [0, 2, 10][Math.floor(seed / 3) % 3],
      config: {
        gossipMs: [20, 50, 100][seed % 3],
        commitMs: seed % 4 === 0 ? 5 : 0,
        escrow: { minChunk: 1 + (seed % 7) },
        leaderCooldownMs: 1500,
        retireAfterMs: 800,
      },
      fault: () => {
        if (calm) return null;
        const u = w.rand();
        return u < loss / 2 ? "request" : u < loss ? "reply" : null;
      },
    });
    const l = new Ledger();
    const tickets = 200 + 11 * seed;
    await w.run(async () => {
      while (!(await w.client.reset({ tickets }).then(() => true, () => false))); // resets may be lost too
      const running = load(
        w,
        6000,
        150 + (seed % 4) * 80,
        (i) => (w.rand() < 0.02 ? { op: "addTickets", args: { n: 5 } } : { op: ["stock", "join", "buy", "buy"][Math.floor(w.rand() * 4)]!, args: { userId: `z${i}` } }),
        () => REGIONS[Math.floor(w.rand() * w.rand() * 5)]!,
        l.sink,
      );
      const chaos = (async () => {
        const until = w.clock.now() + 6000;
        while (w.clock.now() < until) {
          await w.clock.sleep(100 + w.rand() * 400);
          const names = [...w.nodes.keys()];
          // One in three hits the leader: it is the interesting one.
          const target = w.rand() < 0.33 ? leaders(w)[0]?.name : names[Math.floor(w.rand() * names.length)];
          if (target && w.nodes.has(target)) w.crash(target, w.rand() < 0.3 ? 0 : w.rand() * 500);
        }
      })();
      const moves = (async () => {
        for (let k = 0; k < 3; k++) {
          await w.clock.sleep(1000 + w.rand() * 800);
          void w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
        }
      })();
      await Promise.all([running, chaos, moves]);
      calm = true;
      await w.clock.sleep(8000);
      await check(w, l, tickets, `seed ${seed}`);
    });
    return { w, l };
  }

  it("holds every guarantee with a crash every ~300 ms and 3% of all messages lost", async () => {
    let crashes = 0;
    let sold = 0;
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 15); seed++) {
      const { w, l } = await scenario(seed, 0.03);
      crashes += w.crashes;
      sold += l.sales.size;
    }
    expect(crashes).toBeGreaterThan(100);
    expect(sold).toBeGreaterThan(1000);
  });

  it("replays the same run for the same seed", async () => {
    const [x, y] = [await scenario(5, 0.03), await scenario(5, 0.03)];
    expect(x.w.messages).toBe(y.w.messages);
    expect(x.w.storage).toEqual(y.w.storage);
    expect([...x.l.sales]).toEqual([...y.l.sales]);
  });
});

describe("journal", () => {
  const clock = { now: () => 0, sleep: async () => {} };

  it("round-trips the values state may hold and refuses the rest", () => {
    const v = {
      m: new Map<unknown, unknown>([["a", new Set([1, -0])], [2, { d: new Date(5) }]]),
      u: undefined, n: [NaN, Infinity, undefined, null], b: 12n, bytes: new Uint8Array([1, 2]), s: "\u0000t",
    };
    expect(decode(encode(v))).toEqual(v);
    expect(() => encode({ f: () => 1 })).toThrow(/function/);
    expect(() => encode({ f: new Float64Array(2) })).toThrow(/Float64Array/);
  });

  it("recovers exactly the committed prefix through ring wrap-around, checkpoints and split values", async () => {
    const disk = new Map<string, unknown>();
    const storage = {
      get: async (k: string) => structuredClone(disk.get(k)),
      put: async () => {},
      write: async (rows: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(rows)) v === undefined ? disk.delete(k) : disk.set(k, structuredClone(v));
      },
    };
    let list: number[] = [];
    let blob = "";
    const open = () => new Journal(storage, clock, { durable: true, commitMs: 0 }, { sections: { blob: () => blob }, base: () => list });
    let j = open();
    for (let i = 0; i < 1300; i++) {
      list.push(i);
      j.log(i);
      if (i % 100 === 50) {
        blob = "x".repeat(i * 1200); // up to 1.5 M chars: several parts
        j.mark("blob");
      }
      await j.settled();
      if (i % 97 === 0 || i === 1299) {
        j = open();
        const r = (await j.load())!;
        list = [...r.base, ...r.entries];
        expect(list.length).toBe(i + 1);
        expect(list[i]).toBe(i);
        expect(r.sections.blob).toBe(blob);
      }
    }
  });

  it("coalesces: ops that arrive during a commit share the next one", async () => {
    const w = world(8, { storageMs: 10, config: { spawnOpsPerSec: 1e9 } });
    await w.run(async () => {
      await w.client.reset({ tickets: 1000 });
      const before = w.storage.commits;
      await Promise.all(Array.from({ length: 300 }, (_, i) => w.client.call("us-east", "buy", { userId: `b${i}` })));
      expect(w.storage.commits - before).toBeLessThan(45); // 300 ms of work at 1 op/ms, 10 ms per commit
    });
  });

  it("bytes per op stay flat however many small mints and returns there were", async () => {
    const w = world(8, { config: { spawnOpsPerSec: 1e9 } });
    await w.run(async () => {
      await w.client.reset({ tickets: 0 });
      const cost: number[] = [];
      for (let k = 0; k < 4; k++) {
        const before = w.storage.chars;
        for (let i = 0; i < 300; i++) await w.client.call("us-east", "addTickets", { n: 1 });
        cost.push((w.storage.chars - before) / 300);
      }
      expect(cost[3]).toBeLessThan(2 * cost[0]!);
      expect(cost[3]).toBeLessThan(400);
    });
    // Scattered tokens that come back in any order end up as one range again.
    const t = new Tokens();
    for (let i = 0; i < 997; i++) t.add([(i * 7) % 997, ((i * 7) % 997) + 1]);
    expect(t.count).toBe(997);
    expect(t.ranges.length).toBeLessThan(500); // compacted when it has doubled
    expect(new Set(serials(t.take(997))).size).toBe(997);
  });

  it("an idle object writes nothing", async () => {
    const w = world(9);
    await w.run(async () => {
      await w.client.reset({ tickets: 100 });
      await load(w, 1000, 100, buy("i"), everywhere);
      await w.clock.sleep(4000);
      const before = w.storage.rows;
      await w.clock.sleep(20_000);
      expect(w.storage.rows - before).toBe(0);
    });
  });
});
