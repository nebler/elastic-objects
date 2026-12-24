/**
 * Demo Worker: implements demo/CONTRACT.md for two modes of one ticket sale.
 *
 *   /api/plain/*    one ordinary Durable Object in the home region
 *   /api/elastic/*  the TicketSale elastic object (runtime/examples/ticket-sale.ts)
 *
 * Anything else is served from demo/dashboard/dist when wrangler is started
 * with --assets (see scripts/dev.mjs).
 */
import { ElasticError } from "@elastic-objects/runtime";
import { elasticClient, elasticObject } from "@elastic-objects/runtime/cloudflare";
import { Window } from "@elastic-objects/runtime/core";
import { auditSale, defineTicketSale } from "@elastic-objects/runtime/examples/ticket-sale";
import { blood } from "./blood.js";
import { type Env, REGIONS, latency, runtimeOptions, settings } from "./config.js";
import type { PlainTicketDO } from "./plain.js";

export { PlainTicketDO } from "./plain.js";
/** TicketSale, with its stock read computed by the Blood kernel (same result as the TS version). */
const TicketSale = defineTicketSale(blood.stock);
export const TicketSaleDO = elasticObject(TicketSale, "ELASTIC", runtimeOptions);

// Per-isolate router state (locally there is one isolate, so this is global).
const sales = (env: Env) => elasticClient(TicketSale, env.ELASTIC, runtimeOptions(env));
let elastic: ReturnType<typeof sales> | null = null;
/** The demo has one sale. */
const SALE = "sale";
const plainWindow = new Window();
/** Requests the guard below refused before they reached the elastic client. */
const elasticShed = new Window();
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
      (mode === "plain" ? plainWindow : elasticShed).record(Date.now(), "shed", 0, false);
      return fail("overloaded", "host saturated");
    }
    if (guarded) inflight[mode]++;
    try {
      return mode === "plain" ? await plain(env, action, region, body) : await elasticMode(env, action, region, body);
    } catch (e) {
      return fail(e instanceof ElasticError && e.code === "overloaded" ? "overloaded" : "error", e instanceof ElasticError ? e.message : String(e));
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
  elastic ??= sales(env);
  const sale = elastic.get(SALE, { region });
  const admin = elastic.admin(SALE);
  const userId = String(body.userId ?? "anon");
  switch (action) {
    case "reset":
      await admin.reset({ tickets: Number(body.tickets ?? 1000) });
      return json({ ok: true });
    case "buy": {
      const r = await sale.buy({ userId });
      return r.soldOut ? fail("sold_out") : json({ ok: true, ticketId: r.ticketId });
    }
    case "join":
      await sale.join({ userId });
      return json({ ok: true });
    case "stock":
      return json(await sale.stock());
    case "addtickets":
      return json({ ok: true, ...(await sale.addTickets({ n: Number(body.n ?? 100) })) });
    case "move":
      await admin.moveLeader(region);
      return json({ ok: true });
    case "stats": {
      const s = await admin.stats();
      const l = s.leader;
      if (!l) return fail("error", "not reset yet");
      const w = s.client;
      return json({
        mode: "elastic",
        leaderRegion: l.leaderRegion,
        copies: l.copies,
        shares: l.shares,
        opsPerSec: {
          read: w.perSec.read ?? 0,
          merge: w.perMethod.join ?? 0,
          // buy is a merge that takes from a quantity: exclusive in meaning, served locally from a share.
          exclusive: (w.perSec.exclusive ?? 0) + (w.perMethod.buy ?? 0),
        },
        errorsPerSec: w.errorsPerSec + elasticShed.summary(Date.now()).errorsPerSec,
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
      const a = await admin.audit();
      if (!a) return fail("error", "not reset yet");
      const { invalidTickets, ...audit } = auditSale(a.state);
      const { pool, shares, minted } = a.quantities.stock!;
      const held = pool + Object.values(shares).reduce((x, y) => x + y, 0);
      return json({ ...audit, unsoldTokens: held, minted, conserved: held + audit.sold === minted });
    }
    default:
      return fail("error", `unknown action ${action}`);
  }
}
