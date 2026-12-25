/** One balance as a plain Durable Object, and as an elastic object that stays alone, with the shipped and the adaptive policy. No injected latency. */
import { DurableObject } from "cloudflare:workers";
import { elasticClient, elasticObject } from "@rt/do.js";
import { Allowance } from "../../allowance-bench/src/allowance.js";

const latency = { scale: 0 };
const fixed = { config: { spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 }, latency };
/** `waits: false` below keeps it alone at any rate that one object can take. */
const adaptive = { config: { policy: "adaptive" as const }, latency };
export const FixedDO = elasticObject(Allowance, "FIXED", () => fixed);
export const AdaptiveDO = elasticObject(Allowance, "ADAPTIVE", () => adaptive);

export class CentralDO extends DurableObject<any> {
  private left: number | undefined;
  async create(units: number) {
    this.left = units;
    await this.ctx.storage.put("left", units);
  }
  async move(units: number): Promise<boolean> {
    this.left ??= (await this.ctx.storage.get<number>("left"))!;
    if (units < 0 && this.left + units < 0) return false;
    this.left += units;
    void this.ctx.storage.put("left", this.left, { allowConcurrency: true });
    await this.ctx.storage.sync();
    return true;
  }
}

let clients: Record<string, any> | undefined;
export default {
  async fetch(req: Request, env: any): Promise<Response> {
    clients ??= { fixed: elasticClient(Allowance, env.FIXED, fixed), adaptive: elasticClient(Allowance, env.ADAPTIVE, adaptive) };
    const u = new URL(req.url);
    const [, sys, op] = u.pathname.split("/") as [string, string, string];
    const key = u.searchParams.get("key")!;
    const n = Number(u.searchParams.get("n"));
    if (sys === "ping") return new Response("ok");
    if (sys === "central") {
      const o = env.CENTRAL.get(env.CENTRAL.idFromName(key));
      return Response.json((await (op === "create" ? o.create(n) : o.move(op === "reserve" ? -n : n))) ?? null);
    }
    if (op === "create") return Response.json(await clients[sys].create(key, { units: n }));
    const o = clients[sys].get(key, { region: "us-east" });
    if (op === "stats") return Response.json(await clients[sys].admin(key).stats());
    return Response.json((await (op === "reserve" ? o.reserve({ units: n }, { waits: false }) : o.settle({ held: n, cost: 0 }, { waits: false }))) ?? null);
  },
};
