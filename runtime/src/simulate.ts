/**
 * `simulate(def)`: a definition on the simulator, behind the same typed client
 * that a Worker uses. Time is virtual, and the same seed gives the same run.
 */
import { Copy } from "./core/copy.js";
import type { Elastic, Methods } from "./core/elastic.js";
import type { Shape, View } from "./core/fields.js";
import { Leader } from "./core/leader.js";
import { type Config, type DeepPartial, names } from "./core/node.js";
import type { LatencyOptions } from "./core/regions.js";
import { SimWorld } from "./core/sim.js";
import { type Admin, type Client, type Stub, typedClient } from "./core/typed.js";

export interface SimulateOptions {
  seed?: number;
  /**
   * "everywhere" (the default): every region has a copy from the start, and
   * copies exchange writes only twice a second, so calls from two regions
   * really do run apart. "autoscale": copies come and go with the load, as in
   * production. A new object then has none, and hides most mistakes.
   */
  copies?: "everywhere" | "autoscale";
  config?: DeepPartial<Config>;
  latency?: LatencyOptions;
}

export interface Simulation<S extends Shape, P, M extends Methods> extends Client<S, P, M> {
  readonly regions: string[];
  /** Let every copy send what it has and hear what the others did. */
  settle(): Promise<void>;
  /** Let virtual time pass. */
  sleep(ms: number): Promise<void>;
  /** The object's state with every write in it. Throws if the books do not balance. */
  exact(id: string): Promise<View<S, "settled">>;
}

const EVERYWHERE: DeepPartial<Config> = {
  gossipMs: 500,
  spawnOpsPerSec: 1e9,
  retireAfterMs: 1e15,
  scaleUpUtil: 1e9,
  scaleDownUtil: -1,
  leaderMinOpsPerSec: 1e9,
};

export function simulate<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, opts: SimulateOptions = {}): Simulation<S, P, M> {
  const everywhere = opts.copies !== "autoscale";
  const w = new SimWorld(def.core, { seed: opts.seed, latency: opts.latency, config: { ...(everywhere && EVERYWHERE), ...opts.config } });
  const client = typedClient(def, w.client);

  // Virtual time moves only while somebody waits for something.
  let waiting = 0;
  let moving = false;
  const move = async () => {
    if (moving) return;
    moving = true;
    while (waiting > 0) await w.advance(10);
    moving = false;
  };
  const drive = async <T>(f: () => Promise<T>): Promise<T> => {
    waiting++;
    void move();
    try {
      return await f();
    } finally {
      waiting--;
    }
  };
  const driven = <T extends object>(o: T): T =>
    Object.fromEntries(Object.entries(o).map(([k, f]) => [k, (...args: unknown[]) => drive(() => f(...args))])) as T;

  const running = <T>(kind: abstract new (...args: any[]) => T, id?: string): T[] =>
    [...w.nodes].filter(([name, n]) => n instanceof kind && (id === undefined || names.parse(name).id === id)).map(([, n]) => n as T);
  const cover = async (id: string) => {
    const router = w.client.get(id);
    const lead = (await router.topology(true))!.leader.name;
    const leader = running(Leader, id).find((l) => l.name === lead)!;
    for (const r of w.latency.regions) await leader.spawnCopy(r);
    await router.topology(true);
  };

  return {
    regions: [...w.latency.regions],
    create: (id, params) =>
      drive(async () => {
        const made = await client.create(id, params);
        if (made.created && everywhere) await cover(id);
        return made;
      }),
    destroy: (id) => drive(() => client.destroy(id)),
    get: (id, from) => driven(client.get(id, from)) as Stub<M>,
    admin(id) {
      const admin = client.admin(id);
      return driven<Admin<S, P>>({
        ...admin,
        async reset(params) {
          const r = await admin.reset(params);
          if (everywhere) await cover(id);
          return r;
        },
      });
    },
    settle: () =>
      drive(async () => {
        // The first round delivers, the second one brings what others delivered.
        for (let round = 0; round < 2; round++) {
          for (const c of running(Copy)) await c.gossip(); // a round that is under way may have left without the latest write
          await Promise.all(running(Copy).map((c) => c.gossip()));
        }
      }),
    sleep: (ms) => drive(() => w.clock.sleep(ms)),
    exact: (id) =>
      drive(async () => {
        const a = await client.admin(id).audit();
        if (!a) throw new Error(`simulate: there is no object "${id}"`);
        if (!a.consistent) throw new Error(`simulate: ${[...a.problems, ...a.missing.map((m) => `${m} did not answer`)].join("; ")}`);
        return a.state;
      }),
  };
}
