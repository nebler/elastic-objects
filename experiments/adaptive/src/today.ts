/**
 * npm run today      writes results/today-*.json. One process for each part: single, flapping, classes.
 * What the unmodified runtime does today: when copies come and go, and what one copy costs beside a central object.
 */
import { writeFileSync } from "node:fs";
import { Central } from "../../allowance-bench/src/baselines.js";
import { ElasticSystem } from "../../allowance-bench/src/elastic.js";
import { WEIGHTS, build } from "../../allowance-bench/src/workload.js";
import { counter, defineElastic, register } from "@rt/index.js";
import { SimWorld } from "@rt/core/sim.js";
import { seeded } from "@rt/core/clock.js";
import { drive } from "./drive.js";
import { inside } from "./inspect.js";

const TUNED = { escrow: { horizonMs: 5000, lowWaterMs: 2000 }, spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9 };
const near = { home: "nearest" as const };
const NEVER = { ...near, config: { spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 } };
const part = process.argv[2] ?? "single";
const rows: unknown[] = [];
const seedOf = (f: (seed: number) => Promise<any>) => Promise.all([1, 2, 3].map(f));
const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

// 1. One copy, beside a central object. Same requests.
if (part === "single")
 for (const weights of [WEIGHTS, { "us-east": 1 } as any])
  for (const rate of [0.02, 0.1, 1, 10, 100, 400]) {
    const row: any = { regions: Object.keys(weights).length, rate };
    for (const [name, make] of Object.entries({ central: (s: number) => new Central(s), single: (s: number) => new ElasticSystem(s, NEVER) })) {
      const ms = await seedOf(async (seed) => (await drive(make(seed), build({ seed, seconds: Math.max(20, Math.min(3000, 1000 / rate)), rate, fill: 4, weights }))).m);
      row[name] = Object.fromEntries((["p50", "p99", "messages", "rows", "activeMs", "cost"] as const).map((k) => [k, mid(ms.map((m) => m[k]))]));
    }
    rows.push(row);
    console.log(JSON.stringify(row));
  }

// 2. Copies started in ten minutes of steady load: a policy that is sure of itself starts each once.
if (part === "flapping")
 for (const [name, config] of Object.entries({ shipped: {}, tuned: TUNED }))
  for (const rate of [0.1, 0.5, 1, 3, 10, 30]) {
    const rs = await seedOf(async (seed) => {
      const sys = new ElasticSystem(seed, { ...near, config });
      let [sum, n] = [0, 0];
      const { m } = await drive(sys, build({ seed, seconds: 600, rate, fill: 4 }), { warmMs: 60_000, watch: { everyMs: 1000, f: () => ((sum += inside(sys).copies), n++) } });
      const i = inside(sys);
      return { started: i.started, moves: i.moves, meanCopies: sum / n, cost: m.cost, p50: m.p50, p99: m.p99 };
    });
    const row = { settings: name, rate, ...Object.fromEntries(Object.keys(rs[0]!).map((k) => [k, mid(rs.map((r: any) => r[k]))])) };
    rows.push(row);
    console.log(JSON.stringify(row));
  }

// 3. What counts as demand? One class of method at a time, 20 calls/s from eu, leader in us-east.
const Probe = defineElastic({
  name: "Probe",
  state: { n: counter(), v: register(0) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({ look: read((s) => s.v.peek()), add: merge((s) => s.n.add(1)), put: exclusive((s, { v }: { v: number }) => s.v.set(v)) }),
});
if (part === "classes")
 for (const op of ["look", "add", "put"]) {
  const w = new SimWorld(Probe.core, { seed: 1, config: { leaderMinOpsPerSec: 1e9 } });
  await w.run(() => w.client.create({}));
  const rand = seeded(5);
  const [m0, r0] = [w.messages, w.storage.rows];
  const calls: Promise<unknown>[] = [];
  let [n, sum] = [0, 0];
  await w.run(async () => {
    for (let t = 0; t < 60_000; ) {
      const gap = -50 * Math.log(1 - rand());
      t += gap;
      await w.clock.sleep(gap);
      const t0 = w.clock.t;
      calls.push(w.client.call("eu", op, { v: 1 }).then(() => ((sum += w.clock.t - t0), n++)));
    }
    await Promise.all(calls);
  });
  const leader = [...w.nodes.values()].find((x: any) => x.name.includes("/leader/")) as any;
  const row = { class: { look: "read", add: "merge", put: "exclusive" }[op], calls: n, meanMs: sum / n, copies: leader.copies.size, started: leader.nextCopy, messagesPerCall: (w.messages - m0) / n, rowsPerCall: (w.storage.rows - r0) / n };
  rows.push(row);
  console.log(JSON.stringify(row));
}
writeFileSync(`results/today-${part}.json`, `${JSON.stringify({ kind: "simulated", runtime: "commit 0242e09", seeds: part === "classes" ? 1 : 3, rows }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(4)) : v), 1)}\n`);
