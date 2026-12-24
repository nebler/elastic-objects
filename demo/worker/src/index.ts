/**
 * Demo Worker: implements demo/CONTRACT.md for two modes of one ticket sale.
 *
 *   /api/plain/*    one ordinary Durable Object in the home region
 *   /api/elastic/*  the TicketSale elastic object (runtime/examples/ticket-sale.ts)
 *
 * Anything else is served from demo/dashboard/dist when wrangler is started
 * with --assets (see scripts/dev.mjs).
 */
import { type ElasticClient, Window, defineElastic, elasticClient, elasticObject, lattice } from "@elastic-objects/runtime";
import { TicketSale, auditSale, type Sale } from "@elastic-objects/runtime/examples/ticket-sale";
import { blood } from "./blood.js";
import { type Env, REGIONS, latency, runtimeOptions, settings } from "./config.js";
import type { PlainTicketDO } from "./plain.js";

export { PlainTicketDO } from "./plain.js";
/** TicketSale, with its stock read computed by the Blood kernel (same result as the TS version). */
const TicketSaleBlood = defineElastic<Sale, { tickets: number }>({
  ...TicketSale,
  read: {
    stock: (s, _args, ctx) => ({ remaining: blood.stock(s.total, lattice.sum(s.soldBy)), stalenessMs: Math.round(ctx.stalenessMs) }),
  },
});
export const TicketSaleDO = elasticObject(TicketSaleBlood, "ELASTIC", runtimeOptions);

// Per-isolate router state (locally there is one isolate, so this is global).
let elastic: ElasticClient | null = null;
const plainWindow = new Window();
/**
 * Requests in flight per mode. Locally the whole demo shares one workerd
 * thread; if it saturates, requests would queue invisibly and time out. This
 * guard sheds them with "overloaded" instead. It models nothing about DOs.
 */
const inflight = { plain: 0, elastic: 0 };
const DATA_OPS = new Set(["buy", "join", "stock"]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" },
  });

const fail = (reason: "sold_out" | "overloaded" | "error", detail?: string) =>
  json({ ok: false, reason, ...(detail ? { detail } : {}) }, reason === "overloaded" ? 503 : reason === "error" ? 500 : 200);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type",
        },
      });
    }
    const m = url.pathname.match(/^\/api\/(plain|elastic)\/([a-z]+)$/);
    if (url.pathname === "/api/blood") return json({ selftest: blood.selftest(), stock_100_30: blood.stock(100, 30), exports: blood.exports });
    if (url.pathname === "/api/config") return json({ ...settings(env), regions: REGIONS, rttMs: latency(env).rttMs("us-east", "asia"), runtime: (globalThis as any).navigator?.userAgent });
    if (!m) {
      if (env.ASSETS) return env.ASSETS.fetch(req);
      return new Response("elastic-objects demo: see demo/CONTRACT.md for /api routes", { status: 404 });
    }
    const [, mode, action] = m as unknown as [string, "plain" | "elastic", string];
    let body: any = {};
    if (req.method === "POST") body = await req.json().catch(() => ({}));
    const region = body.region ?? url.searchParams.get("region") ?? settings(env).home;
    if (!REGIONS.includes(region)) return json({ ok: false, reason: "error", detail: `unknown region ${region}` }, 400);
    const guarded = DATA_OPS.has(action);
    if (guarded && inflight[mode] >= settings(env).maxInflight) {
      (mode === "plain" ? plainWindow : elastic?.window)?.record(Date.now(), "shed", 0, false);
      return fail("overloaded", "host saturated");
    }
    if (guarded) inflight[mode]++;
    try {
      return mode === "plain" ? await plain(env, action, region, body) : await elasticMode(env, action, region, body);
    } catch (e) {
      return fail("error", String(e));
    } finally {
      if (guarded) inflight[mode]--;
    }
  },
};

// ---- plain ------------------------------------------------------------------

async function plain(env: Env, action: string, region: string, body: any): Promise<Response> {
  const home = settings(env).home;
  const stub = env.PLAIN.get(env.PLAIN.idFromName("sale")) as any as PlainTicketDO;
  const lat = latency(env);
  const oneWay = lat.oneWayMs(region, home);
  /** One client→home round trip (the DO sleeps the latency), recorded in the stats window. */
  const call = async (cls: string, f: () => Promise<any>): Promise<any> => {
    const t0 = Date.now();
    const out = await f();
    plainWindow.record(Date.now(), cls, Date.now() - t0, out.ok || (out as any).reason === "sold_out");
    return out;
  };
  switch (action) {
    case "reset":
      return json(await stub.reset(Number(body.tickets ?? 1000)));
    case "buy": {
      const r = (await call("exclusive", () => stub.buy(String(body.userId ?? "anon"), oneWay))) as any;
      return r.ok ? json({ ok: true, ticketId: r.ticketId }) : fail(r.reason);
    }
    case "join": {
      const r = (await call("merge", () => stub.join(oneWay))) as any;
      return r.ok ? json({ ok: true }) : fail(r.reason);
    }
    case "stock": {
      const r = (await call("read", () => stub.stock(oneWay))) as any;
      return r.ok ? json({ remaining: r.remaining, stalenessMs: 0 }) : fail(r.reason);
    }
    case "stats": {
      const s = (await stub.stats()) as any;
      const w = plainWindow.summary(Date.now());
      const copies = Object.fromEntries(REGIONS.map((r) => [r, r === home ? 1 : 0]));
      return json({
        mode: "plain",
        leaderRegion: home,
        copies,
        shares: {},
        opsPerSec: { read: w.perSec.read ?? 0, merge: w.perSec.merge ?? 0, exclusive: w.perSec.exclusive ?? 0 },
        errorsPerSec: w.errorsPerSec,
        p50Ms: w.p50Ms,
        p99Ms: w.p99Ms,
        sold: s.sold,
        remaining: s.remaining,
        joined: s.joined,
        events: [],
        total: s.total,
        queueMs: s.queueMs,
      });
    }
    case "addtickets": {
      const r = (await stub.addTickets(Number(body.n ?? 100), oneWay)) as any;
      return r.ok ? json(r) : fail(r.reason);
    }
    case "audit":
      return json(await stub.audit());
    default:
      return fail("error", `unknown action ${action}`);
  }
}

// ---- elastic ----------------------------------------------------------------

async function elasticMode(env: Env, action: string, region: string, body: any): Promise<Response> {
  elastic ??= elasticClient(TicketSaleBlood, env.ELASTIC, runtimeOptions(env));
  const c = elastic;
  const outcome = async (op: string, args: unknown) => {
    const out = await c.call(region, op, args);
    if (!out.ok) return { error: fail(out.reason === "overloaded" ? "overloaded" : "error", out.detail) };
    return { value: out.value as any, stalenessMs: out.stalenessMs };
  };
  switch (action) {
    case "reset":
      await c.reset({ tickets: Number(body.tickets ?? 1000) });
      return json({ ok: true });
    case "buy": {
      const r = await outcome("buy", { userId: String(body.userId ?? "anon") });
      if (r.error) return r.error;
      return r.value.soldOut ? fail("sold_out") : json({ ok: true, ticketId: r.value.ticketId });
    }
    case "join": {
      const r = await outcome("join", { userId: String(body.userId ?? "anon") });
      return r.error ?? json({ ok: true });
    }
    case "stock": {
      const r = await outcome("stock", {});
      return r.error ?? json({ remaining: r.value.remaining, stalenessMs: r.value.stalenessMs });
    }
    case "addtickets": {
      const r = await outcome("addTickets", { n: Number(body.n ?? 100) });
      return r.error ?? json({ ok: true, total: r.value.result.total });
    }
    case "move": {
      await c.moveLeader(region);
      return json({ ok: true });
    }
    case "stats": {
      const s = await c.stats();
      const l = s.leader as any;
      if (!l) return fail("error", "not reset yet");
      const w = s.client;
      return json({
        mode: "elastic",
        leaderRegion: l.leaderRegion,
        copies: l.copies,
        shares: l.shares,
        opsPerSec: {
          read: w.perSec.read ?? 0,
          merge: w.perSec.merge ?? 0,
          // buy is an escrow op: exclusive in meaning, served locally from a share.
          exclusive: (w.perSec.exclusive ?? 0) + (w.perSec.escrow ?? 0),
        },
        errorsPerSec: w.errorsPerSec,
        p50Ms: w.p50Ms,
        p99Ms: w.p99Ms,
        sold: l.summary.sold,
        remaining: l.summary.remaining,
        joined: l.summary.joined,
        events: l.events,
        total: l.minted,
        pool: l.pool,
        epoch: l.epoch,
      });
    }
    case "audit": {
      const a = await c.audit();
      if (!a) return fail("error", "not reset yet");
      const { invalidTickets, ...audit } = auditSale(a.state as Sale);
      const held = a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0);
      return json({ ...audit, ok: audit.ok && invalidTickets === 0, unsoldTokens: held, minted: a.minted, conserved: held + audit.sold === a.minted });
    }
    default:
      return fail("error", `unknown action ${action}`);
  }
}
