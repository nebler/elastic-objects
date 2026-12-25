/**
 * The lab: the elastic runtime on deployed Durable Objects, and what measures it.
 *
 * Every route but /health needs `Authorization: Bearer $ADMIN_TOKEN`, reads
 * included, because each call costs money. Routes that touch an object also
 * need the guard to be armed (see guard.ts). The generators run this same file
 * with other bindings (gen.jsonc).
 */
import { ElasticError } from "@elastic-objects/runtime";
import { DEFAULT_REGIONS } from "@elastic-objects/runtime/core";
import { type Env } from "./env.js";
import { type Plan, generate } from "./gen.js";
import { Meter, guard } from "./guard.js";
import { type Kind, callMethod, client, createObject, destroyObject, node } from "./kinds.js";
import { probe, samples } from "./probes.js";
import { whereAmI } from "./where.js";

export { BudgetDO, SaleDO } from "./objects.js";
export { GuardDO } from "./guard.js";
export { PlainDO, ProbeDO } from "./probes.js";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function authorized(req: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32) return false; // never open by accident
  const hash = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([hash(req.headers.get("authorization") ?? ""), hash(`Bearer ${env.ADMIN_TOKEN}`)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Small integer from a request, or a refusal. */
function int(v: unknown, max: number, fallback: number): number {
  const n = v === undefined ? fallback : Number(v);
  if (!(Number.isInteger(n) && n > 0 && n <= max)) throw new ElasticError("bad_argument", `a whole number from 1 to ${max} is needed`);
  return n;
}
function region(v: unknown): string {
  if (typeof v !== "string" || !DEFAULT_REGIONS.includes(v)) throw new ElasticError("bad_argument", `region must be one of ${DEFAULT_REGIONS.join(", ")}`);
  return v;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === "/health") return json({ ok: true, build: env.BUILD });
    if (!(await authorized(req, env))) return json({ error: "unauthorized" }, 401);
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    try {
      const body = (await req.json().catch(() => ({}))) as any;
      return json(await route(pathname, body, env, req));
    } catch (e: any) {
      const x = ElasticError.from(e);
      return json({ error: x?.detail ?? String(e?.message ?? e), code: x?.code, ran: x?.ran }, x?.code === "bad_argument" ? 400 : x?.code === "not_found" ? 404 : 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(path: string, body: any, env: Env, req: Request): Promise<unknown> {
  const kind = body.kind as Kind;
  const id = String(body.id ?? "");
  switch (path) {
    // Always allowed: they stop things, or cost next to nothing.
    case "/admin/kill": return guard(env).kill();
    case "/admin/status": return guard(env).status();
    case "/admin/arm": return guard(env).arm(Number(body.minutes), Number(body.ops));
    case "/admin/destroy": return destroyObject(env, kind, id);
    case "/where": return { ...(await whereAmI(env)), region: env.REGION, build: env.BUILD, ingress: (req.cf as any)?.colo ?? null };
  }
  if (!(await new Meter(env, 1).take())) throw new Error("not armed: POST /admin/arm first, or the time or ops are used up");
  switch (path) {
    case "/admin/create":
      await guard(env).register(kind, id);
      return createObject(env, kind, id, body.params);
    case "/admin/move":
      await client(env, kind).admin(id).moveLeader(region(body.region));
      return client(env, kind).admin(id).topology();
    case "/admin/topology": {
      const t = await client(env, kind).admin(id).topology();
      if (!t) return null;
      const nodes = [t.leader, ...t.copies];
      const where = await Promise.all(nodes.map((n) => node(env, kind, n.name).where().catch((e: unknown) => ({ colo: null, error: String(e) }))));
      return { epoch: t.epoch, version: t.version, leader: t.leader.name, nodes: nodes.map((n, i) => ({ ...n, ...where[i] })) };
    }
    case "/admin/stats": return (await client(env, kind).admin(id).stats()).leader;
    case "/admin/audit": return audit(env, kind, id);
    case "/admin/crash":
      await node(env, kind, String(body.node)).crash().catch(() => {});
      return { crashed: body.node };
    case "/call": {
      const t = Date.now();
      const value = await callMethod(env, kind, id, region(body.region), String(body.op), body.args ?? {}, body.key);
      return { value, ms: Date.now() - t };
    }
    case "/gen": return generate(env, { ...(body as Plan), region: region(body.region) });
    // ---- the platform itself
    case "/probe/where": {
      return Promise.all(DEFAULT_REGIONS.map(async (r) => ({ region: r, ...(await probe(env, r).where()) })));
    }
    /** From this Worker to an object in each region. */
    case "/probe/rtt": {
      const n = int(body.n, 100, 20);
      const out: Record<string, unknown> = {};
      for (const r of DEFAULT_REGIONS) {
        const to = probe(env, r);
        await to.ping();
        out[r] = await samples(n, () => to.ping());
      }
      return out;
    }
    /** From an object in `region` to one in each region. */
    case "/probe/matrix": {
      const from = probe(env, region(body.region));
      const n = int(body.n, 100, 20);
      const out: Record<string, unknown> = {};
      for (const r of DEFAULT_REGIONS) out[r] = await from.rttTo(r, n);
      return out;
    }
    case "/probe/commits": return probe(env, region(body.region)).commits(int(body.n, 200, 50), int(body.bytes, 100_000, 300));
    /**
     * Do calls to Durable Objects share the limit of six open connections per
     * request? The docs do not say. 24 naps of 250 ms take 250 ms if not, 1 s if so.
     */
    case "/probe/fanout": {
      const to = probe(env, "us-east");
      await to.ping();
      const t = Date.now();
      await Promise.all(Array.from({ length: 24 }, () => to.nap(250)));
      return { calls: 24, napMs: 250, ms: Date.now() - t };
    }
    case "/probe/wipe":
      await Promise.all(DEFAULT_REGIONS.flatMap((r) => [probe(env, r, 0).wipe(), probe(env, r, 1).wipe()]));
      return { ok: true };
    default: throw new ElasticError("bad_argument", `no route ${path}`);
  }
}

/** The runtime's own books, and beside them what the state says. The driver compares both with what callers were told. */
async function audit(env: Env, kind: Kind, id: string) {
  if (kind === "plain") return { count: await callMethod(env, kind, id, "us-east", "count", {}) };
  if (kind === "budget") {
    const a = await client(env, "budget").admin(id).audit() as any;
    if (!a) return null;
    return { ...books(a, "cents"), granted: a.state.granted.value(), spent: a.state.spent.value() };
  }
  const a = await client(env, "sale").admin(id).audit() as any;
  if (!a) return null;
  return { ...books(a, "stock"), released: a.state.released.value(), joined: a.state.queue.value(), notes: a.state.notes?.value() ?? null, tickets: a.state.sales.value().map((s: any) => s.ticketId) };
}
function books(a: any, quantity: string) {
  const q = a.quantities[quantity];
  const held = Object.values(q.shares as Record<string, number>).reduce((x, y) => x + y, 0);
  return { consistent: a.consistent, missing: a.missing, problems: a.problems, pool: q.pool, held, taken: q.spent, minted: q.minted, unissued: q.unissued, conserved: q.pool + held + q.spent === q.minted };
}
