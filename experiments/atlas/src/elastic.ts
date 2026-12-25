/** The runtime of this repository, unmodified, in its own simulator, with a meter on every node's timer. */
import type { Elastic } from "@rt/index.js";
import type { ElasticClient } from "@rt/core/client.js";
import { type Config, type DeepPartial, type Net } from "@rt/core/node.js";
import type { Region } from "@rt/core/regions.js";
import { SimWorld } from "@rt/core/sim.js";
import { typedClient } from "@rt/core/typed.js";
import { type Answer, REGIONS, type System, type Usage } from "./world.js";

const ID = "x";
interface Meter {
  since: number | null;
  ms: number;
  alarmMs: number;
  keep: boolean;
}

export class ElasticSystem extends SimWorld implements System {
  private routers: Record<Region, ElasticClient>;
  private up = new Map<string, Meter>();
  /** Messages to nodes that held no timer: each keeps its object up for a few ms. */
  private brief = 0;
  readonly events: string[] = [];

  constructor(
    private object: Elastic<any, any, any>,
    seed: number,
    config: DeepPartial<Config>,
    private params: unknown,
    private shape: (s: any) => unknown,
  ) {
    super(object.core, { seed, config, latency: { regions: [...REGIONS] } });
    const inner = this.net;
    const net: Net = {
      call: (from, to, method, args) => {
        if (this.up.get(to)?.since == null) this.brief++;
        return inner.call(from, to, method, args);
      },
    };
    (this as any).net = net;
    (this as any).client = this.router();
    this.routers = Object.fromEntries(REGIONS.map((r) => [r, this.router()]));
  }

  override node(name: string) {
    const fresh = !this.nodes.has(name);
    const n = super.node(name) as any;
    if (!fresh) return n;
    const owner = Object.hasOwn(n.deps, "setTick") ? n.deps : Object.getPrototypeOf(n.deps);
    const set = owner.setTick;
    const m: Meter = { since: null, ms: 0, alarmMs: 0, keep: false };
    this.up.set(name, m);
    owner.setTick = (ms: number | null, keepAlive = true) => {
      this.close(m);
      if (ms !== null) [m.since, m.keep] = [this.clock.now(), keepAlive];
      set(ms, keepAlive);
    };
    return n;
  }

  private close(m: Meter) {
    if (m.since === null) return;
    const ms = this.clock.now() - m.since;
    m.ms += ms;
    if (m.keep) m.alarmMs += ms;
    m.since = null;
  }

  async start() {
    await this.client.get(ID).create(this.params);
  }

  async call(region: Region, method: string, args: any): Promise<Answer> {
    const out = await this.routers[region]!.get(ID).call(region, method, args);
    return out.ok ? { ok: true, value: (out as any).value } : { ok: false, why: `${out.code}/${out.ran}${out.code === "threw" ? `: ${out.detail}` : ""}` };
  }

  async final() {
    const a = await typedClient(this.object, this.client).admin(ID).audit();
    if (!a?.consistent) throw new Error(`audit: ${JSON.stringify([a?.problems, a?.missing])}`);
    return this.shape(a.state);
  }

  /** For the notes: copies and leader now. */
  copies() {
    const t = (this.routers.asia!.get(ID) as any).topo; // as the router in asia knows it
    const per: Record<string, number> = {};
    for (const c of t?.copies ?? []) per[c.region] = (per[c.region] ?? 0) + 1;
    return `leader ${t?.leader.region}; copies ${JSON.stringify(per)}`;
  }

  usage(): Usage {
    let [ms, alarmMs] = [0, 0];
    for (const m of this.up.values()) {
      const open = m.since !== null;
      this.close(m);
      if (open) m.since = this.clock.now();
      ms += m.ms;
      alarmMs += m.alarmMs;
    }
    return { messages: this.messages, rows: this.storage.rows, activeMs: ms + 3 * this.brief, alarms: Math.floor(alarmMs / 5000) };
  }
}
