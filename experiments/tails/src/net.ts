/** Faults, and the bound for lending between copies, put around the network of an ElasticSystem from outside. */
import { names } from "@rt/core/node.js";
import { seeded } from "@rt/core/clock.js";
import type { ElasticSystem } from "@bench/elastic.js";
import type { Budget } from "@bench/world.js";

export interface Faults {
  /** Share of the messages between nodes that vanish without an error: half of them requests, half answers. */
  lost?: number;
  /** Share that arrives a second time, up to 3 s later. */
  twice?: number;
  /** A random node loses its memory about this often, and is down for `downMs`. */
  crashEvery?: number;
  downMs?: number;
}

export function rig(sys: ElasticSystem, seed: number, o: { faults?: Faults; peers?: boolean }) {
  const start = sys.start.bind(sys);
  const stats = { lost: 0, twice: 0, crashes: 0, over: false };
  sys.start = async (budgets: Budget[]) => {
    await start(budgets);
    const rand = seeded(seed * 104729);
    for (const cloud of sys.clouds.values() as Iterable<any>) {
      const inner = cloud.net.call;
      const { faults: f, peers } = o;
      const { clock } = sys;
      cloud.net.call = async (from: string, to: string, method: string, args: any) => {
        const between = cloud.sender !== null;
        if (peers && method === "borrow") {
          const others = new Set<string>([...cloud.nodes.keys()].filter((n: string) => /\/(copy|leader)\//.test(n)).map(names.regionOf));
          others.delete(from);
          const near = cloud.latency.nearest(from, others) ?? names.regionOf(to);
          const trip = () => clock.sleep(cloud.latency.oneWayMs(from, near) * (1 + rand() * 0.5));
          cloud.messages++, cloud.crossMessages++;
          const msg = structuredClone(args);
          await trip();
          const res = structuredClone(await cloud.deliver(to, method, msg));
          await trip();
          return res;
        }
        if (!f || !between || stats.over) return inner(from, to, method, args);
        const silence = () => (stats.lost++, clock.sleep(1e9));
        const fate = rand();
        if (fate < f.lost! / 2) return silence();
        // An op without a key is never delivered twice: two calls would be right.
        if (method !== "op" && rand() < (f.twice ?? 0)) {
          stats.twice++;
          const msg = structuredClone(args);
          void clock.sleep(rand() * 3000).then(() => inner(from, to, method, msg)).catch(() => {});
        }
        const res = await inner(from, to, method, args);
        return fate < f.lost! ? silence() : res;
      };
      if (f?.crashEvery)
        void (async () => {
          for (;;) {
            await clock.sleep(f.crashEvery! * 2 * rand());
            if (stats.over) return;
            const up = [...cloud.nodes.keys()].filter((n: string) => /\/(copy|leader)\//.test(n));
            if (up.length) stats.crashes++, cloud.crash(up[Math.floor(rand() * up.length)], (f.downMs ?? 500) * rand());
          }
        })();
    }
  };
  return stats;
}
