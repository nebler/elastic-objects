/**
 * Runs an elastic object in three regions, with a copy in each from the start,
 * behind the same `World` as any other object. Your definition's method names
 * are the operations.
 */
import type { Elastic } from "@elastic-objects/runtime";
import { Leader } from "@rt/core/leader.js";
import { names } from "@rt/core/node.js";
import { SimWorld } from "@rt/core/sim.js";
import { typedClient } from "@rt/core/typed.js";
import { REGIONS, RTT, type Region, World } from "@kit/world";

const ID = "x";

export class ElasticWorld extends World {
  private w: SimWorld;
  private stubs: Record<string, any>;

  constructor(def: Elastic, seed: number) {
    super();
    this.w = new SimWorld(def.core, {
      seed,
      latency: { regions: [...REGIONS], rttMs: RTT },
      // As in `simulate`: copies stay, and hear from each other twice a second.
      config: { gossipMs: 500, spawnOpsPerSec: 1e9, retireAfterMs: 1e15, scaleUpUtil: 1e9, scaleDownUtil: -1, leaderMinOpsPerSec: 1e9 },
      fault: () => {
        const { lose } = this.faults;
        if (!lose) return null;
        if (this.rand() < lose) return "request";
        return this.rand() < lose ? "reply" : null;
      },
    });
    const net = this.w.net as { call: (...a: any[]) => Promise<any> };
    const call = net.call.bind(net);
    net.call = (from, to, method, args) => {
      if (this.rand() >= this.faults.late) return call(from, to, method, args);
      const m = structuredClone(args);
      return this.w.clock.sleep(200 + this.rand() * 4800).then(() => call(from, to, method, m));
    };
    const client = typedClient(def, this.w.client);
    this.stubs = Object.fromEntries(REGIONS.map((r) => [r, client.get(ID, { region: r })]));
  }

  async start(params: unknown) {
    await this.w.run(async () => {
      const router = this.w.client.get(ID);
      await router.create(params);
      const lead = (await router.topology(true))!.leader.name;
      const leader = this.w.nodes.get(lead) as Leader;
      for (const r of REGIONS) await leader.spawnCopy(r);
      await router.topology(true);
    });
  }

  now = () => this.w.clock.t;
  sleep = (ms: number) => this.w.clock.sleep(ms);
  rand = () => this.w.rand();
  run = <T>(f: () => Promise<T>) => this.w.run(f, 3_600_000);

  async once(region: Region, op: string, args: unknown, o: { key?: string; first?: boolean } = {}) {
    const f = this.stubs[region]![op];
    if (!f) throw new Error(`the object has no method ${op}`);
    return f(args, o.key === undefined ? undefined : { key: o.key, first: o.first });
  }

  crash(region: Region, downMs: number) {
    for (const name of [...this.w.nodes.keys()]) if (names.regionOf(name) === region) this.w.crash(name, downMs);
  }
}

/** Your object, created with `params`, running everywhere. */
export async function world(def: Elastic<any, any, any>, params: unknown, seed = 1): Promise<World> {
  const w = new ElasticWorld(def, seed);
  await w.start(params);
  return w;
}
