/**
 * SwarmBoard on real Durable Objects. POST /call {mode, region, method, args, opts}.
 *   mode "elastic"  the runtime's own DO wrapper and router
 *   mode "plain"    PlainObject inside one DO
 * Injected latency and virtual CPU cost are the same in both.
 */
import { DurableObject } from "cloudflare:workers";
import { elasticClient, elasticObject } from "../../../runtime/src/cloudflare.js";
import { Latency, coalescingClock, withConfig } from "../../../runtime/src/core/index.js";
import { auditBoard } from "../audit.js";
import { PlainObject } from "../plain.js";
import { SWARM_CONFIG } from "../config.js";
import { SwarmBoard, type SwarmParams } from "../swarm-board.js";

interface Env { ELASTIC: DurableObjectNamespace<any>; PLAIN: DurableObjectNamespace<any> }

const options = { config: SWARM_CONFIG, latency: { scale: 1 } };

export const SwarmBoardDO = elasticObject(SwarmBoard, "ELASTIC", () => options);

export class PlainSwarmDO extends DurableObject<Env> {
  private o = new PlainObject(SwarmBoard, { clock: coalescingClock(), rand: Math.random, latency: new Latency(options.latency), config: withConfig(options.config) });
  reset(params: SwarmParams) { this.o.reset(params); }
  call(region: string, method: string, args: unknown): Promise<any> { return this.o.call(region, method, args); }
  audit(): any { return auditBoard(this.o.audit()); }
}

const boards = (env: Env) => elasticClient(SwarmBoard, env.ELASTIC, options);
let client: ReturnType<typeof boards> | undefined;
const ID = "swarm";

export default {
  async fetch(req: Request, env: Env) {
    client ??= boards(env);
    const admin = client.admin(ID);
    const ns: any = env.PLAIN; // the RPC types of a generic method recurse without end
    const plain = ns.get(ns.idFromName(ID));
    const url = new URL(req.url);
    const body = req.method === "POST" ? ((await req.json()) as any) : {};
    const elastic = (body.mode ?? url.searchParams.get("mode")) !== "plain";
    switch (url.pathname) {
      case "/call":
        try {
          const board = client.get(ID, { region: body.region }) as any;
          return Response.json({ value: (await (elastic ? board[body.method](body.args, body.opts) : plain.call(body.region, body.method, body.args))) ?? null });
        } catch (e) {
          return Response.json({ error: String((e as Error).message) }); // it says what failed and whether the call ran
        }
      case "/reset": await (elastic ? admin.reset(body.params) : plain.reset(body.params)); return Response.json({ ok: true });
      case "/audit": return Response.json(elastic ? auditBoard((await admin.audit())!) : await plain.audit());
      case "/stats": return Response.json(elastic ? await admin.stats() : {});
      default: return new Response("not found", { status: 404 });
    }
  },
};
