/** Local-workerd probe: the same counter as a plain DO and as an elastic object. */
import { DurableObject } from "cloudflare:workers";
import { defineElastic, elasticClient, elasticObject, lattice } from "../../../runtime/src/index.js";

interface S { n: Record<string, number>; x: number }
const Counter = defineElastic<S>({
  name: "Counter", state: () => ({ n: {}, x: 0 }), init: () => ({ n: {}, x: 0 }),
  join: (a, b) => (lattice.maxMap(a.n, b.n), (a.x = Math.max(a.x, b.x)), a),
  read: { get: (s) => lattice.sum(s.n) + s.x },
  merge: { inc: (s, _a, c) => ({ n: { [c.replica]: (s.n[c.replica] ?? 0) + 1 }, x: 0 }) },
  exclusive: { incr: (s) => ({ result: s.x + 1, delta: { n: {}, x: s.x + 1 } }) },
});
/** No injected latency and no virtual CPU: pure protocol overhead. */
const bare = { latency: { scale: 0 }, config: { cpuMs: { read: 0, merge: 0, exclusive: 0, escrow: 0, gossip: 0 } } };

let boots = 0, ticks = 0;
export class PlainDO extends DurableObject<any> {
  boot = ++boots;
  async get() { return (await this.ctx.storage.get<number>("n")) ?? 0; }
  async incr() { const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1; await this.ctx.storage.put("n", n); return n; }
  bootId() { return this.boot; }
}
export class CounterDO extends (elasticObject(Counter, "ELASTIC", () => bare) as any) {
  boot = ++boots; bootId() { return this.boot; }
  build(name: string) { const n = super.build(name), t = n.tick?.bind(n); n.tick = () => (ticks++, t()); return n; } // count ticks
}
export class DefaultDO extends (elasticObject(Counter, "STOCK") as any) {}

const stats = (xs: number[]) => { xs.sort((a, b) => a - b); return { mean: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2), p50: xs[xs.length >> 1], p99: xs[Math.floor(xs.length * 0.99)] }; };
const client = (env: any, key: string, o: any = bare) => elasticClient({ ...Counter, name: key }, env.ELASTIC, o);
const plain = (env: any, key: string) => env.PLAIN.get(env.PLAIN.idFromName(key)) as any;
async function time(n: number, f: (i: number) => Promise<unknown>) { const xs: number[] = []; for (let i = 0; i < n; i++) { const t = Date.now(); await f(i); xs.push(Date.now() - t); } return stats(xs); }

export default {
  async fetch(req: Request, env: any): Promise<Response> {
    const u = new URL(req.url), n = Number(u.searchParams.get("n") ?? 50), p = u.searchParams.get("p") ?? "a";
    const J = (x: unknown) => Response.json(x);
    switch (u.pathname) {
      case "/create": return J({ plainFirstWrite: await time(n, (i) => plain(env, `${p}${i}`).incr()), elasticResetPlusFirstWrite: await time(n, async (i) => { const c = client(env, `${p}${i}`); await c.reset({}); const o = await c.call("us-east", "incr", {}); if (!o.ok) throw new Error(JSON.stringify(o)); }) });
      case "/first": return J({ plainRead: await time(n, (i) => plain(env, `${p}${i}`).get()), elasticRead: await time(n, async (i) => { const o = await client(env, `${p}${i}`).call("us-east", "get", {}); if (!o.ok || o.value !== 1) throw new Error(JSON.stringify(o)); }) });
      case "/steady": {
        const s = plain(env, "steady"); await s.incr(); const c = client(env, "steady"); await c.reset({}); await c.call("us-east", "incr", {});
        return J({ plainRead: await time(n, () => s.get()), elasticRead: await time(n, () => c.call("us-east", "get", {})), elasticReadNewIsolate: await time(n, () => client(env, "steady").call("us-east", "get", {})),
          plainWrite: await time(n, () => s.incr()), elasticExclusive: await time(n, () => c.call("us-east", "incr", {})) });
      }
      case "/defaults": { // elasticObject(def, binding) and elasticClient(def, ns) exactly as shipped, no options
        const c = elasticClient({ ...Counter, name: "dflt" }, env.STOCK); await c.reset({});
        return J({ euRead: await time(20, () => c.call("eu", "get", {})), asiaWrite: await time(20, () => c.call("asia", "incr", {})) });
      }
      case "/boot": { const i = `${p}0`, t = await client(env, i).topology();
        return J({ plain: await plain(env, i).bootId(), leader: await env.ELASTIC.get(env.ELASTIC.idFromName(t!.leader.name)).bootId(), directory: await env.ELASTIC.get(env.ELASTIC.idFromName(`${i}/dir/us-east`)).bootId() }); }
      case "/make": { const kind = u.searchParams.get("kind"); for (let i = 0; i < n; i += 25) await Promise.all(Array.from({ length: Math.min(25, n - i) }, (_, k) => kind === "plain" ? plain(env, `${p}${i + k}`).incr() : client(env, `${p}${i + k}`).reset({}))); return J({ made: n, kind }); }
      case "/dir": { const c = client(env, "steady"); await c.topology(); const t = Date.now(); let k = 0; await Promise.all(Array.from({ length: 50 }, async () => { while (Date.now() - t < 3000) { await env.ELASTIC.get(env.ELASTIC.idFromName("steady/dir/us-east")).handle("steady/dir/us-east", "topology", null); k++; } })); return J({ directoryCallsPerSec: Math.round((k * 1000) / (Date.now() - t)) }); }
      case "/ticks": { const a = ticks; await scheduler.wait(5000); return J({ ticksPerSec: (ticks - a) / 5 }); }
      case "/bogus": { for (let i = 0; i < n; i++) await client(env, `nope-${p}-${i}`).call("eu", "get", {}); return J({ lookedUp: n }); }
    }
    return new Response("?", { status: 404 });
  },
};
