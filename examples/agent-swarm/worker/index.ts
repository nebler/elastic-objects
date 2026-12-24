/**
 * SwarmBoard on real Durable Objects. POST /call {mode, region, op, args}.
 *   mode "elastic"  the runtime's own DO wrapper and router
 *   mode "plain"    PlainObject inside one DO
 * Injected latency and virtual CPU cost are the same in both.
 */
import { DurableObject } from "cloudflare:workers";
import { Latency, coalescingClock, elasticClient, elasticObject, withConfig } from "../../../runtime/src/index.js";
import { PlainObject } from "../plain.js";
import { SWARM_CONFIG } from "../config.js";
import { SwarmBoard } from "../swarm-board.js";

interface Env { ELASTIC: DurableObjectNamespace<any>; PLAIN: DurableObjectNamespace<any> }

const options = { config: SWARM_CONFIG, latency: { scale: 1 } };

export const SwarmBoardDO = elasticObject(SwarmBoard, "ELASTIC", () => options);

export class PlainSwarmDO extends DurableObject<Env> {
  private o = new PlainObject(SwarmBoard, { clock: coalescingClock(), rand: Math.random, latency: new Latency(options.latency), config: withConfig(options.config) });
  reset(params: unknown) { this.o.reset(params); }
  call(region: string, op: string, args: unknown): Promise<any> { return this.o.call(region, op, args); }
  audit(): any { return { state: this.o.state, pool: this.o.pool.count, shares: {}, minted: this.o.minted }; }
}

let client: ReturnType<typeof elasticClient> | undefined;

export default {
  async fetch(req: Request, env: Env) {
    client ??= elasticClient(SwarmBoard, env.ELASTIC, options);
    const ns = env.PLAIN as any; // Workers' RPC types recurse without end on Outcome's `unknown`
    const plain = ns.get(ns.idFromName("swarm"));
    const url = new URL(req.url);
    const body = req.method === "POST" ? ((await req.json()) as any) : {};
    const elastic = (body.mode ?? url.searchParams.get("mode")) !== "plain";
    switch (url.pathname) {
      case "/call": return Response.json(await (elastic ? client.call(body.region, body.op, body.args) : plain.call(body.region, body.op, body.args)));
      case "/reset": await (elastic ? client.reset(body.params) : plain.reset(body.params)); return Response.json({ ok: true });
      case "/audit": return Response.json(await (elastic ? client.audit() : plain.audit()));
      case "/stats": return Response.json(elastic ? await client.stats() : {});
      default: return new Response("not found", { status: 404 });
    }
  },
};
