/**
 * The elastic core on Rivet Actors: real engine, real actors, real RPC, one OS
 * process per region, injected latency at 10%. Mirrors runtime/test/workers.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ElasticError } from "@elastic-objects/runtime/core";
import { TicketSale, auditSale } from "@elastic-objects/runtime/examples/ticket-sale";
import { Register, checkLinearizable } from "../../../runtime/test/objects.js";
import { ACTOR, defaultPlacement, elasticClient, elasticRouter } from "../src/rivet.js";
import { type Cluster, startCluster } from "./cluster.js";
import { OPTS, REGIONS } from "./options.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let world: Cluster;
beforeAll(async () => void (world = await startCluster(8810)), 90_000);
afterAll(() => world?.stop(), 30_000);

async function hammer(ms: number, n: number, f: (i: number, k: number) => Promise<void>) {
  const end = Date.now() + ms;
  await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      for (let k = 0; Date.now() < end; k++) await f(i, k);
    }),
  );
}

const pidOf = async (name: string, region: string) =>
  (await world.client[ACTOR].getOrCreate(name.split("/"), defaultPlacement(region)).whereami()).pid;

describe("elastic objects on Rivet Actors", () => {
  it("refuses internal messages from a client without the secret", async () => {
    const c = elasticRouter(TicketSale, world.client, OPTS).get("guarded");
    await c.create({ tickets: 5 });
    const leader = (await c.topology(true))!.leader;
    const h = world.client[ACTOR].getOrCreate(leader.name.split("/"), defaultPlacement(leader.region));
    for (const m of ["retire", "borrow"]) expect((await h.handle(m, {})).refused).toMatch(/unauthorized/);
    expect(await c.call("eu", "buy", { userId: "a" })).toMatchObject({ ok: true });
    expect(await elasticRouter(TicketSale, world.client, { ...OPTS, secret: "wrong" }).get("guarded").call("eu", "buy", {})).toMatchObject({ ok: false, ran: "no" });
  });

  it("places each region in its own process", () => {
    expect(new Set(Object.values(world.pids)).size).toBe(REGIONS.length);
  });

  it("TicketSale: spawns copies, moves the leader mid-sale, converges, never oversells", async () => {
    const sales = elasticClient(TicketSale, world.client, OPTS);
    const c = sales.admin("s");
    await sales.create("s", { tickets: 400 });
    let won = 0, soldOut = 0, joins = 0, reads = 0, failed = 0;
    const errors = new Set<string>();
    const work = hammer(4000, 25, async (i, k) => {
      const op = (["join", "stock", "buy"] as const)[k % 3]!;
      const sale = sales.get("s", { region: REGIONS[i % 5]! });
      const userId = `w${i}-${k}`;
      try {
        if (op === "join") (await sale.join({ userId }), joins++);
        else if (op === "stock") (await sale.stock(), reads++);
        else if ((await sale.buy({ userId })).soldOut) soldOut++;
        else won++;
      } catch (e) {
        failed++;
        errors.add(e instanceof ElasticError ? e.message : String(e));
      }
    });
    await sleep(1200);
    await c.moveLeader("asia");
    await work;
    await sleep(500);

    const a = (await c.audit())!;
    const audit = auditSale(a.state);
    const { pool, shares, minted } = a.quantities.stock!;
    const stats = (await c.stats()).leader;
    console.log("ticket sale", { won, soldOut, joins, reads, failed, audit, pool, shares, copies: stats.copies, leader: stats.leader });
    expect([...errors]).toEqual([]);
    expect(audit.ok).toBe(true);
    expect(audit.sold).toBe(won);
    expect(won).toBe(400);
    expect(soldOut).toBeGreaterThan(0);
    expect(a.state.queue.value()).toBe(joins);
    expect(pool + Object.values(shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(minted);

    // The leader moved, and it runs in another region's process.
    expect(stats.events.some((e: any) => e.kind === "leader_move" && e.region === "asia")).toBe(true);
    const t = (await c.topology())!;
    expect(await pidOf(t.leader.name, t.leader.region)).toBe(world.pids[t.leader.region]);
    // Copies exist in several regions, each in its own region's process.
    expect(new Set(t.copies.map((x) => x.region)).size).toBeGreaterThanOrEqual(3);
    for (const x of t.copies) expect(await pidOf(x.name, x.region)).toBe(world.pids[x.region]);
  });

  it("Register: exclusive ops linearize through 3 leader moves; merges converge on every copy", async () => {
    const c = elasticRouter({ core: Register }, world.client, OPTS);
    await c.reset({});
    const history: any[] = [];
    let likes = 0;
    const work = hammer(5000, 20, async (i, k) => {
      const op = (["incr", "like", "cas"] as const)[k % 3]!;
      const args = op === "cas" ? { expect: k, next: k + 1 } : {};
      const start = Date.now();
      const out = await c.call(REGIONS[i % 5]!, op, args);
      if (!out.ok) throw new Error(JSON.stringify(out));
      if (op === "like") likes++;
      else history.push({ op, args, ...(out.value as any), start, end: Date.now() });
    });
    for (const r of ["eu", "asia", "us-east"]) {
      await sleep(1000);
      await c.moveLeader(r);
    }
    await work;
    const moves = ((await c.stats()).leader as any).events.filter((e: any) => e.kind === "leader_move");
    console.log("register", { exclusive: history.length, likes, moves: moves.map((e: any) => e.detail) });
    expect(history.length).toBeGreaterThan(200);
    expect(checkLinearizable(history)).toBeNull();
    expect(moves.length).toBeGreaterThanOrEqual(3);

    // Quiesce, then ask every copy directly: all must report the same merged count.
    await sleep(1500);
    const t = (await c.topology(true))!;
    const seen = await Promise.all(
      [t.leader, ...t.copies].map(async (n) => {
        const h = world.client[ACTOR].getOrCreate(n.name.split("/"), defaultPlacement(n.region));
        return (await h.handle("op", { op: "likes", args: {}, origin: n.region, $: { a: OPTS.secret } })).value.value;
      }),
    );
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(new Set(seen)).toEqual(new Set([likes]));
  });
});
