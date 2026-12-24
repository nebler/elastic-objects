/**
 * Integration tests in the real Workers runtime (workerd via the Cloudflare
 * Vitest plugin): real Durable Objects, real RPC, real alarms, real time,
 * with injected latency scaled to 10%.
 */
import { abortAllDurableObjects, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { elasticClient, elasticRouter } from "../src/do.js";
import { TicketSale as Typed } from "../examples/ticket-sale.js";
import { TicketSale, auditSale, joined, sales as salesOf } from "./sale.js";
import { Register, checkLinearizable } from "./objects.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const opts = { latency: { scale: 0.1 }, config: { topologyTtlMs: 100 } };

/** Closed-loop workers: `n` concurrent clients each issuing ops for `ms`. */
async function hammer(ms: number, n: number, f: (i: number, k: number) => Promise<void>) {
  const end = Date.now() + ms;
  await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      for (let k = 0; Date.now() < end; k++) await f(i, k);
    }),
  );
}

describe("elastic objects on Durable Objects", () => {
  it("spawns copies, converges merges, never oversells", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts);
    await c.reset({ tickets: 400 });
    let won = 0;
    let joins = 0;
    await hammer(3000, 25, async (i, k) => {
      const region = REGIONS[i % 5]!;
      const op = k % 3 === 0 ? "join" : k % 3 === 1 ? "stock" : "buy";
      const out = await c.call(region, op, { userId: `w${i}-${k}` });
      if (out.ok && op === "buy" && (out.value as any).ticketId !== undefined) won++;
      if (out.ok && op === "join") joins++;
    });
    await sleep(500);
    const a = (await c.audit())!;
    const audit = auditSale(a.state);
    expect(audit.ok).toBe(true);
    expect(audit.sold).toBe(won);
    expect(joined(a.state)).toBe(joins);
    expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(a.minted);
    const stats = (await c.stats()).leader as any;
    const copies = Object.values(stats.copies as Record<string, number>).reduce((x, y) => x + y, 0);
    expect(copies).toBeGreaterThanOrEqual(3);
  });

  it("keeps exclusive ops linearizable through leader migrations", async () => {
    const c = elasticRouter({ core: Register }, env.REGISTER, opts);
    await c.reset({});
    const history: any[] = [];
    const work = hammer(4000, 15, async (i, k) => {
      const op = k % 2 === 0 ? "incr" : "cas";
      const args = op === "cas" ? { expect: k, next: k + 1 } : {};
      const start = Date.now();
      const out = await c.call(REGIONS[i % 5]!, op, args);
      if (out.ok) history.push({ op, args, ...(out.value as any), start, end: Date.now() });
    });
    for (const r of ["eu", "asia", "us-east"]) {
      await sleep(900);
      await c.moveLeader(r);
    }
    await work;
    expect(history.length).toBeGreaterThan(200);
    expect(checkLinearizable(history)).toBeNull();
    const stats = (await c.stats()).leader as any;
    expect(stats.events.filter((e: any) => e.kind === "leader_move").length).toBeGreaterThanOrEqual(3);
  });

  it("keeps every acknowledged op when any object restarts", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts);
    await c.reset({ tickets: 600 });
    const won = new Map<number, string>();
    let joins = 0;
    let done = false;
    const work = hammer(4000, 20, async (i, k) => {
      const op = k % 3 === 0 ? "join" : "buy";
      const userId = `v${i}-${k}`;
      const out = await c.call(REGIONS[i % 5]!, op, { userId }).catch(() => ({ ok: false }) as const);
      if (!out.ok) return void (await sleep(20));
      const ticket = (out.value as any)?.ticketId;
      if (op === "join") joins++;
      else if (ticket !== undefined) {
        expect(won.has(ticket), `ticket ${ticket} sold twice`).toBe(false);
        won.set(ticket, userId);
      }
    }).then(() => (done = true));
    // Crash one object at a time, mid-flight: the leader, the directory, then copies in turn.
    let crashes = 0;
    for (let k = 0; !done; k++) {
      await sleep(250);
      const t = (await c.topology(true).catch(() => null))!;
      if (!t) continue;
      const names = [t.leader.name, "TicketSale/dir/us-east", ...t.copies.map((x) => x.name)];
      const stub = env.TICKETS.get(env.TICKETS.idFromName(names[k % names.length]!));
      await runInDurableObject(stub, (_o, state) => state.abort("test crash")).catch(() => {});
      crashes++;
    }
    await work;
    // Then all of them at once, without a goodbye.
    await abortAllDurableObjects();
    await sleep(500);
    const a = (await c.audit())!;
    const s = a.state;
    const audit = auditSale(s);
    expect(crashes).toBeGreaterThan(5);
    expect(a.consistent).toBe(true);
    expect(audit.ok).toBe(true);
    const by = new Map(salesOf(s));
    for (const [t, u] of won) expect(by.get(t)).toBe(u);
    expect(won.size).toBeGreaterThan(100);
    expect(joined(s)).toBeGreaterThanOrEqual(joins);
    expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(a.minted);
    expect(((await c.stats()).leader as any).events.some((e: any) => e.kind === "recover")).toBe(true);
  });

  it("an alarm alone brings a restarted copy back to deliver what it owes", async () => {
    // Copies that gossip every 1.5 s, so the leader has not heard of the latest ops.
    const c = elasticRouter({ core: TicketSale }, env.SLOW, opts);
    await c.reset({ tickets: 100 });
    let joins = 0;
    for (let k = 0; k < 20 && !(await c.topology(true))!.copies.some((x) => x.region === "eu"); k++) {
      await hammer(300, 5, async () => void ((await c.call("eu", "join", {})).ok && joins++));
    }
    await hammer(400, 5, async () => void ((await c.call("eu", "join", {})).ok && joins++));
    const t = (await c.topology(true))!;
    const eu = t.copies.filter((x) => x.region === "eu");
    expect(eu.length).toBeGreaterThan(0);
    const stub = (n: string) => env.SLOW.get(env.SLOW.idFromName(n));
    const joined = async () => ((await (stub(t.leader.name) as any).handle(t.leader.name, "stats", null)) as any).summary.joined;
    expect(await joined()).toBeLessThan(joins); // the rest is only on the copy
    await abortAllDurableObjects();
    // Nobody calls the copy; only its alarm (5 s at most) can wake it.
    await sleep(8000);
    expect(await joined()).toBe(joins);
  });

  it("an idle object holds no timer and no alarm on any of its nodes, so it can hibernate", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts).get("idle/one");
    await c.create({ tickets: 100_000 });
    let sold = 0;
    await hammer(1500, 15, async (i, k) => void ((await c.call(REGIONS[i % 5]!, "buy", { userId: `${i}-${k}` })).ok && sold++));
    const t = (await c.topology(true))!;
    expect(t.copies.length).toBeGreaterThan(1);
    // Copies retire after 5 quiet seconds, then the leader stops too.
    await sleep(9000);
    const nodes = [t.leader.name, "TicketSale:idle%2Fone/dir/us-east", ...t.copies.map((x) => x.name)];
    for (const name of nodes) {
      const stub = env.TICKETS.get(env.TICKETS.idFromName(name));
      const held = await runInDurableObject(stub, async (o: any, state) => ({ timer: o.timer, tick: o.tickMs, alarm: await state.storage.getAlarm() }));
      expect(held, name).toEqual({ timer: null, tick: null, alarm: null });
    }
    expect(((await c.stats()).leader as any).asleep).toBe(true);
    const a = (await c.audit())!;
    expect(a).toMatchObject({ consistent: true, spent: sold, shares: {} });
    expect((await c.call("eu", "buy", { userId: "again" })).ok).toBe(true);
  });

  it("looking up an object that does not exist stores nothing, and racing creators make one", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts).get("maybe");
    expect(await c.call("eu", "buy", { userId: "x" })).toMatchObject({ code: "not_found", ran: "no" });
    const stub = env.TICKETS.get(env.TICKETS.idFromName("TicketSale:maybe/dir/us-east"));
    expect((await runInDurableObject(stub, (_o, state) => state.storage.list())).size).toBe(0);
    const made = await Promise.all([1, 2, 3].map(() => elasticRouter({ core: TicketSale }, env.TICKETS, opts).get("maybe").create({ tickets: 3 })));
    expect(made.filter((m) => m.created)).toHaveLength(1);
    const buy = () => c.call("eu", "buy", { userId: "x" }, { key: "order-1" });
    const outs = [await buy(), await buy()];
    expect(outs[1]).toEqual({ ...outs[0], replayed: true });
    expect(await c.audit()).toMatchObject({ minted: 3, spent: 1, consistent: true });
    await c.destroy();
    expect(await buy()).toMatchObject({ code: "not_found" });
  });

  it("errors that cross real RPC still say whether the op ran", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts).get("strict");
    await expect(c.create({ tickets: -1 })).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    await c.create({ tickets: 1 });
    expect(await c.call("eu", "addTickets", { n: NaN })).toMatchObject({ code: "bad_argument", ran: "no" });
    expect(await c.call("eu", "buy", null)).toMatchObject({ code: "threw", ran: "no" });
  });

  it("with a secret, holding the binding is not enough: only `handle` can be called, and no node can be misnamed", async () => {
    const c = elasticRouter({ core: TicketSale }, env.LOCKED, { ...opts, secret: "s3cret" });
    await c.create({ tickets: 5 });
    const t = (await c.topology(true))!;
    const stub = env.LOCKED.get(env.LOCKED.idFromName(t.leader.name)) as any;
    const refusal = async (f: () => Promise<unknown>) => String(await f().then(() => "it ran", (e) => e));
    expect(await refusal(async () => await stub.handle(t.leader.name, "retire", null))).toMatch(/unauthorized/);
    expect(await refusal(async () => await stub.setTick(null, false))).toMatch(/does not implement/); // would stop its timers
    expect(await refusal(async () => await stub.build(t.leader.name))).toMatch(/does not implement/);
    // A node takes its name from whoever calls first. After an eviction that must not be a stranger.
    await abortAllDurableObjects();
    const again = env.LOCKED.get(env.LOCKED.idFromName(t.leader.name)) as any;
    await again.handle("TicketSale/9/copy/eu/7", "op", {}).catch(() => {});
    const out = await c.call("us-east", "buy", { userId: "x" });
    expect(out).toMatchObject({ ok: true, served: t.leader.name });
  });

  it("a node that cannot recover keeps its alarm, so a later deploy finds what it owes", async () => {
    const c = elasticRouter({ core: TicketSale }, env.TICKETS, opts).get("stuck");
    await c.create({ tickets: 5 });
    const name = (await c.topology(true))!.leader.name;
    const stub = () => env.TICKETS.get(env.TICKETS.idFromName(name));
    await runInDurableObject(stub(), async (_o, state) => {
      await state.storage.put("j/ckpt", { lsn: 1, parts: 1, data: '{"v":99,"s":{},"b":null}' }); // as if newer code wrote it
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await runInDurableObject(stub(), (_o, state) => state.abort("test crash")).catch(() => {});
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(await runInDurableObject(stub(), (_o, state) => state.storage.getAlarm())).toBeGreaterThan(Date.now());
  });

  it("the typed client: results, refusals and keyed calls over real RPC", async () => {
    const sales = elasticClient(Typed, env.TICKETS, opts);
    expect(await sales.create("typed", { tickets: 30 })).toEqual({ created: true });
    expect(await sales.create("typed", { tickets: 30 })).toEqual({ created: false });
    const at = (region: string) => sales.get("typed", { region });
    const out = await Promise.all(Array.from({ length: 40 }, (_, i) => at(REGIONS[i % 5]!).buy({ userId: `u${i}` }, { key: `k${i}`, first: true })));
    const ids = out.flatMap((r) => (r.soldOut ? [] : [r.ticketId]));
    expect(new Set(ids).size).toBe(30);
    expect(await at("sa").buy({ userId: "u3" }, { key: "k3" })).toEqual(out[3]);
    await expect(at("eu").addTickets({ n: -1 })).rejects.toMatchObject({ name: "ElasticError", code: "bad_argument", ran: "no", retryable: false });
    expect(await at("eu").addTickets({ n: 2 })).toEqual({ total: 32 });
    const a = (await sales.admin("typed").audit())!;
    expect(a.problems).toEqual([]);
    expect(a.quantities.stock).toMatchObject({ minted: 32, spent: 30 });
    expect(a.state.sales.value()).toHaveLength(30);
    expect(await sales.destroy("typed")).toEqual({ destroyed: true, silent: [] });
    await expect(at("eu").stock()).rejects.toMatchObject({ code: "not_found", ran: "no" });
  });
});
