/**
 * The HTTP API. Every call is a POST with a JSON body and a bearer token.
 *
 *   /v1/create   { allowance, amount, refill?, onExpire?, maxTtlMs? }
 *   /v1/reserve  { allowance, call, amount, ttlMs?, meta?, token?, repeat? }   200 granted, 402 refused, 503 cannot say
 *   /v1/settle   { hold, used }
 *   /v1/release  { hold }
 *   /v1/balance  { allowance }
 *   /v1/topup    { allowance, ref, amount }
 *   /v1/entries  { allowance, after }          the receipts, in order
 *   /v1/forget   { allowance, through }        after they are stored elsewhere
 */
import { waitUntil } from "cloudflare:workers";
import { ElasticError } from "../../../runtime/src/index.js";
import { elasticClient, elasticObject } from "../../../runtime/src/cloudflare.js";
import { Allowance, refusalOf } from "./allowance.js";
import { AllowanceService, BadRequest } from "./service.js";

export interface Env {
  ALLOWANCE: DurableObjectNamespace<any>;
  ALLOWANCE_TOKEN?: string;
  LATENCY_SCALE?: string;
}

const options = (env: Env) => {
  const scale = Number(env.LATENCY_SCALE ?? 0);
  return { latency: { scale }, config: { locationHints: scale === 0, cpuMs: { read: 0.2, merge: 0.2, exclusive: 0.2, gossip: 0 } } };
};
export const AllowanceDO = elasticObject(Allowance, "ALLOWANCE", options);

const connect = (env: Env) => elasticClient(Allowance, env.ALLOWANCE, options(env));
let objects: ReturnType<typeof connect> | undefined;

const REGIONS = new Set(["us-east", "us-west", "eu", "asia", "sa"]);
/** Good enough to pick a copy: a wrong guess costs time, not money. */
function regionOf(req: Request): string {
  const said = req.headers.get("x-allowance-region");
  if (said && REGIONS.has(said)) return said;
  const cf = req.cf as { continent?: string; longitude?: string } | undefined;
  switch (cf?.continent) {
    case "EU": case "AF": return "eu";
    case "AS": case "OC": return "asia";
    case "SA": return "sa";
    default: return Number(cf?.longitude ?? -80) < -100 ? "us-west" : "us-east";
  }
}

function allowed(req: Request, env: Env): boolean {
  const enc = new TextEncoder();
  const [a, b] = [enc.encode(req.headers.get("authorization") ?? ""), enc.encode(`Bearer ${env.ALLOWANCE_TOKEN}`)];
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!env.ALLOWANCE_TOKEN) return json({ error: "ALLOWANCE_TOKEN is not set, so nobody may call this" }, 500);
    if (!allowed(req, env)) return json({ error: "unauthorized" }, 401);
    if (req.method !== "POST") return json({ error: "use POST" }, 405);
    objects ??= connect(env);
    const service = new AllowanceService({ objects, region: regionOf(req), background: waitUntil });
    try {
      const b = (await req.json().catch(() => null)) as any;
      if (typeof b !== "object" || b === null) throw new BadRequest("the body must be a JSON object");
      const id = () => (typeof b.allowance === "string" && b.allowance ? b.allowance : bad("allowance must be an id"));
      switch (new URL(req.url).pathname) {
        case "/v1/create": {
          const { allowance: _, now: __, ...terms } = b;
          return json(await service.create(id(), terms));
        }
        case "/v1/reserve": {
          const r = await service.reserve(b);
          return json(r, r.granted ? 200 : r.reason === "unavailable" || r.reason === "unknown" ? 503 : 402);
        }
        case "/v1/settle": return json(await service.settle({ hold: String(b.hold), used: b.used }));
        case "/v1/release": return json(await service.release({ hold: String(b.hold) }));
        case "/v1/balance": {
          const r = await service.balance(id());
          return r ? json(r) : json({ error: "not_found" }, 404);
        }
        case "/v1/topup": return json(await service.topUp(id(), b));
        case "/v1/entries": return json(await service.page(id(), Number(b.after ?? 0)));
        case "/v1/forget": return json(await service.forget(id(), Number(b.through)));
        default: return json({ error: "no such path" }, 404);
      }
    } catch (e) {
      if (e instanceof BadRequest || refusalOf(e) === "bad_request") return json({ error: String((e as Error).message) }, 400);
      const x = ElasticError.from(e);
      if (x) return json({ error: x.code, ran: x.ran }, x.code === "not_found" ? 404 : x.code === "bad_argument" ? 400 : 503);
      throw e;
    }
  },
};

const bad = (why: string): never => {
  throw new BadRequest(why);
};
