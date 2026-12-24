/**
 * Integration tests in the real Workers runtime (workerd via the Cloudflare
 * Vitest plugin): real Durable Objects, real RPC, real alarms, real time,
 * with injected latency scaled to 10%.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { elasticClient } from "../src/do.js";
import { TicketSale, auditSale, type Sale } from "../examples/ticket-sale.js";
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
    const c = elasticClient(TicketSale, env.TICKETS, opts);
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
    const audit = auditSale(a.state as Sale);
    expect(audit.ok).toBe(true);
    expect(audit.sold).toBe(won);
    expect(TicketSale.summary!(a.state as Sale).joined).toBe(joins);
    expect(a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0) + audit.sold).toBe(a.minted);
    const stats = (await c.stats()).leader as any;
    const copies = Object.values(stats.copies as Record<string, number>).reduce((x, y) => x + y, 0);
    expect(copies).toBeGreaterThanOrEqual(3);
  });

  it("keeps exclusive ops linearizable through leader migrations", async () => {
    const c = elasticClient(Register, env.REGISTER, opts);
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
});
