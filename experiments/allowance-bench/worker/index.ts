/** Systems A, D (durable, over A's object as its center) and E* as real Durable Objects in local workerd, with injected regional latency. */
import { DurableObject } from "cloudflare:workers";
import { fixedWindow } from "@tk/algorithms/fixed-window";
import type { Decision, Limiter, Store } from "@tk/core/types";
import { twoTier } from "@tk/twotier/index";
import { coalescingClock } from "@rt/core/clock.js";
import { Latency } from "@rt/core/regions.js";
import { elasticClient, elasticObject } from "@rt/do.js";
import { Allowance } from "../src/allowance.js";

const latency = new Latency();
const HOME = "us-east";
const FOREVER = 1e15;
const config = { escrow: { horizonMs: 5000, lowWaterMs: 2000 }, spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9 };

export const ElasticDO = elasticObject(Allowance, "ELASTIC", () => ({ config }));

/** One balance. Both legs of the latency are slept here, as the elastic runtime does. */
export class CentralDO extends DurableObject<any> {
  private left: number | undefined;
  private clock = coalescingClock();
  async create(units: number) {
    this.left = units;
    await this.ctx.storage.put("left", units);
  }
  async move(units: number, ms: number): Promise<boolean> {
    await this.clock.sleep(ms);
    this.left ??= (await this.ctx.storage.get<number>("left"))!;
    const ok = units > 0 || this.left + units >= 0;
    if (ok) {
      this.left += units;
      void this.ctx.storage.put("left", this.left, { allowConcurrency: true });
      await this.ctx.storage.sync();
    }
    await this.clock.sleep(ms);
    return ok;
  }
}

/** One region's ThrottleKit limiter and its purse of refunds. */
export class LeasedDO extends DurableObject<any> {
  private limiter: Limiter | undefined;
  private purse = 0;
  private clock = coalescingClock();
  private async save() {
    void this.ctx.storage.put("purse", this.purse, { allowConcurrency: true });
    await this.ctx.storage.sync();
  }
  async reserve(key: string, region: string, units: number, perSec: number): Promise<boolean> {
    await this.clock.sleep(1);
    this.limiter ??= twoTier({
      strategy: fixedWindow({ limit: FOREVER, windowMs: FOREVER }),
      l2: {
        // The center decides; the transform's cost is what the limiter asks for.
        apply: async (_k: string, f: any) => {
          const cost = f.lua.cost as number;
          const allowed = await this.env.CENTRAL.get(this.env.CENTRAL.idFromName(key)).move(-cost, latency.oneWayMs(region, HOME));
          return { allowed, limit: FOREVER, remaining: 0, resetAt: FOREVER, retryAfterMs: allowed ? 0 : 1 } satisfies Decision;
        },
        reset: async () => {},
      } as unknown as Store,
      mode: "leased",
      lease: { batch: Math.max(16, Math.ceil(5 * perSec)), lowWater: Math.ceil(2 * perSec), windowCoupled: true },
    });
    let ok = this.purse >= units;
    if (ok) this.purse -= units;
    else ok = (await this.limiter.check("k", units)).allowed;
    if (ok) await this.save();
    await this.clock.sleep(1);
    return ok;
  }
  async refund(units: number) {
    await this.clock.sleep(1);
    this.purse += units;
    await this.save();
    await this.clock.sleep(1);
  }
}

export default {
  async fetch(req: Request, env: any): Promise<Response> {
    const u = new URL(req.url);
    const q = (k: string) => u.searchParams.get(k)!;
    const n = (k: string) => Number(q(k));
    const [, sys, op] = u.pathname.split("/");
    const [key, region] = [q("key"), q("region")];
    const central = () => env.CENTRAL.get(env.CENTRAL.idFromName(key));
    const elastic = () => elasticClient(Allowance, env.ELASTIC, { config });
    if (sys === "ping") return new Response("ok");
    if (op === "create") {
      if (sys === "E") await elastic().create(key, { units: n("units") });
      else await central().create(n("units"));
      return new Response("ok");
    }
    if (sys === "E") {
      const o = (routers.get(region) ?? routers.set(region, elastic()).get(region)!).get(key, { region: region as "eu" });
      if (op === "reserve") return Response.json(await o.reserve({ units: n("est") }));
      return Response.json((await o.settle({ held: n("est"), cost: n("actual") })) ?? null);
    }
    if (sys === "A") return Response.json(await central().move(op === "reserve" ? -n("est") : n("est") - n("actual"), latency.oneWayMs(region, HOME)));
    const leased = env.LEASED.get(env.LEASED.idFromName(`${key}@${region}`));
    if (op === "reserve") return Response.json(await leased.reserve(key, region, n("est"), n("perSec")));
    return Response.json((await leased.refund(n("est") - n("actual"))) ?? null);
  },
};
const routers = new Map<string, ReturnType<typeof elasticClient<any, any, any>>>();
