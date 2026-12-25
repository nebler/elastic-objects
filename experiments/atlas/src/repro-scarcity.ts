/**
 * npx tsx src/repro-scarcity.ts : a quantity with fewer units than callers, and nothing else.
 * TAKE=20 : calls for 1 to 39 units instead of one. SEED=n.
 *
 * While units are plentiful, no call leaves its copy. When they are short, up
 * to a quarter of the calls are forwarded to the leader (`Copy.serveMerge`,
 * the branch on `d.short`), which asks every holder, and p99 passes a second.
 */
import { seeded } from "@rt/core/clock.js";
import { SimWorld } from "@rt/core/sim.js";
import { defineElastic, quantity, register } from "@rt/index.js";

const Stock = defineElastic({
  name: "Stock",
  state: { units: quantity({ typicalTake: Number(process.env.TAKE ?? 1) }), puts: register(0) },
  create(s, n: number) {
    s.units.put(n);
  },
  methods: ({ merge, exclusive }) => ({
    take: merge((s, n: number) => s.units.take(n) !== null),
    put: exclusive((s, n: number) => {
      s.puts.set(s.puts.value() + 1);
      s.units.put(n);
    }),
  }),
});

const REGIONS = ["us-east", "eu", "asia"];
const seed = Number(process.env.SEED ?? 1);
/** Mean units per call. Above 1, calls take 1 to 2 * TAKE - 1. */
const TAKE = Number(process.env.TAKE ?? 1);
for (const [rate, calls] of [[2500, 5000], [2500, 1750], [1250, 875], [800, 560]] as const) {
  const perSec = calls * TAKE;
  const w = new SimWorld(Stock.core, { seed });
  const rand = seeded(seed);
  const ms: number[] = [];
  const count = { yes: 0, none: 0, overloaded: 0, other: 0 };
  let toLeader = 0;
  const inner = w.net.call.bind(w.net);
  w.net.call = ((from: string, to: string, method: string, args: any) => {
    if (method === "op" && w.sender) toLeader++; // a node, not a router, sends a call on
    return inner(from, to, method, args);
  }) as typeof w.net.call;
  await w.run(async () => {
    await w.client.create(perSec);
    const began = w.clock.t;
    let open = 0;
    let lastPut = 0;
    while (w.clock.t < began + 20_000) {
      await w.clock.sleep((-Math.log(1 - rand()) * 1000) / rate);
      if (w.clock.t - began > (lastPut + 1) * 1000) {
        lastPut++;
        void w.client.call("us-east", "put", perSec);
      }
      const t0 = w.clock.t;
      open++;
      void w.client.call(REGIONS[Math.floor(rand() * 3)]!, "take", TAKE === 1 ? 1 : 1 + Math.floor(rand() * (2 * TAKE - 1))).then((r) => {
        open--;
        if (t0 < began + 5000) return; // copies are still being made
        if (r.ok) ms.push(w.clock.t - t0);
        count[r.ok ? (r.value ? "yes" : "none") : r.code === "overloaded" ? "overloaded" : "other"]++;
      });
    }
    while (open) await w.clock.sleep(100);
  });
  ms.sort((a, b) => a - b);
  console.log(`seed ${seed}: ${rate} takes/s, ${perSec} units/s: p50 ${ms[ms.length >> 1]!.toFixed(1)} ms, p99 ${ms[Math.floor(ms.length * 0.99)]!.toFixed(0)} ms, ${JSON.stringify(count)}, forwarded to the leader ${toLeader}`);
}
