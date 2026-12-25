/** One random run: calls from every region while regions are cut off, nodes crash and messages are lost, repeated and late. */
import { Vault } from "../build/src/core/vault.js";
import { Leader } from "../build/src/core/leader.js";
import { names } from "../build/src/core/node.js";
import { REGIONS, Witness, type World, failover, world } from "./world.js";

export interface StressOptions {
  seed: number;
  ms?: number;
  witnessCopies?: boolean;
  /** Real drift of the clocks, as a fraction each way. */
  drift?: number;
  /** Take one copy, or region, away for good. */
  lose?: boolean;
  tweak?: (w: World) => void;
}

export async function stress(o: StressOptions) {
  const { seed, ms = 40_000, drift = 0.05 } = o;
  const units = 3000;
  let calm = true;
  const w: World = world(
    seed,
    {
      failover: failover({ witnessCopies: o.witnessCopies ?? false, vaults: seed % 5 === 0 ? [...REGIONS] : ["us-east", "us-west", "eu"] }),
      leaderCooldownMs: 3000,
      escrow: { minChunk: 1 + (seed % 7), leaseMs: seed % 3 === 0 ? 4000 : 0 },
    },
    {
      fault: () => {
        if (calm) return null;
        const u = w.rand();
        return u < 0.01 ? "request" : u < 0.02 ? "reply" : null;
      },
      // An unkeyed call that arrives twice is two calls. One with `first` is promised to be sent once (see plan/failover.md, "Found on the way").
      dup: (m) => (!calm && (m.method !== "op" || (m.args.key !== undefined && !m.args.first)) && w.rand() < 0.02 ? w.rand() * 3000 : null),
      // Clocks up to two minutes apart, and rates at the edge of what is allowed.
      clockErrorMs: (n) => ((hash(n + seed) % 1000) / 1000) * 120_000,
      clockRate: (n) => 1 + drift * (((hash(`${n}r${seed}`) % 1000) / 1000) * 2 - 1),
    },
  );
  o.tweak?.(w);
  const x = new Witness(w, (1 + drift) / (1 - drift) + 0.01);
  const seen = { cuts: 0, crashes: 0, moves: new Set<string>(), regions: new Set<string>(), reaped: 0 };
  await w.run(async () => {
    await w.client.create({ units });
    calm = false;
    void x.watch();
    const tasks: Promise<unknown>[] = [];
    const end = w.clock.now() + ms;
    const faults = (async () => {
      await w.clock.sleep(1500);
      while (w.clock.now() < end - 3000) {
        const u = w.rand();
        const leader = w.leader();
        if (u < 0.45) {
          // One region at a time, or two: then nobody has a majority of three.
          const r = u < 0.2 && leader ? leader.region : REGIONS[Math.floor(w.rand() * 5)]!;
          if (!w.dead.size || w.dead.size > 5) w.cut.add(r);
          seen.cuts++;
          void w.clock.sleep(300 + w.rand() ** 2 * 12_000).then(() => w.cut.delete(r));
        } else {
          const kinds = u < 0.65 ? (n: any) => n instanceof Leader : u < 0.8 ? (n: any) => n instanceof Vault : () => true;
          const up = [...w.nodes].filter(([, n]) => kinds(n)).map(([n]) => n);
          if (up.length) w.crash(up[Math.floor(w.rand() * up.length)]!, w.rand() < 0.5 ? 0 : w.rand() * 5000), seen.crashes++;
        }
        for (const l of w.leaders()) seen.moves.add(l.name), seen.regions.add(l.region);
        await w.clock.sleep(200 + w.rand() * 3000);
      }
    })();
    for (let i = 0; w.clock.now() < end; i++) {
      const u = w.rand();
      const op = u < 0.45 ? "spend" : u < 0.6 ? "bump" : u < 0.75 ? "refuse" : u < 0.9 ? "look" : "hit";
      // Demand wanders, so the policy moves the leader as well.
      const region = REGIONS[w.rand() < 0.5 ? Math.floor(w.clock.now() / 9000 + seed) % 5 : Math.floor(w.rand() * 5)]!;
      tasks.push(x.call(region, op, { keyed: (op === "spend" || op === "bump") && w.rand() < 0.4 }));
      await w.clock.sleep(-Math.log(1 - w.rand()) * 18);
    }
    await faults;
    let gone: string | null = null;
    if (o.lose) {
      // A copy that holds units, in the middle of its sales.
      const c = w.copies().sort((a, b) => b.share().count - a.share().count)[0];
      if (c) (gone = c.name), w.dead.add(gone), w.crash(gone);
      for (let i = 0; i < 100; i++) tasks.push(x.call(REGIONS[i % 5]!, "spend")), await w.clock.sleep(20);
    }
    calm = true;
    w.cut.clear();
    await Promise.all(tasks);
    await w.clock.sleep(20_000);
    const after = await x.call("eu", "bump");
    if (!after.ok) x.problems.push(`no exclusive call succeeds after everything healed: ${JSON.stringify(after)}`);
    if (w.leaders().filter((l) => (l as any).deps.quorum?.valid()).length > 1) x.problems.push("two leaders");
    await x.finish(units);
  }, 3_600_000);
  return { x, w, seen };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}
void names;

if (process.argv[1]?.endsWith("stress.ts")) {
  const [from = 1, n = 10] = process.argv.slice(2).map(Number);
  const opts = { witnessCopies: process.argv.includes("--witness"), lose: process.argv.includes("--lose") };
  const total = { acked: 0, bad: 0, cuts: 0, crashes: 0, leaders: 0 };
  for (let seed = from; seed < from + n; seed++) {
    const t = Date.now();
    try {
      const { x, seen } = await stress({ seed, ...opts });
      const acked = Object.values(x.acked).reduce((a, b) => a + b, 0);
      total.acked += acked;
      total.cuts += seen.cuts;
      total.crashes += seen.crashes;
      total.leaders += seen.moves.size;
      if (x.problems.length) total.bad++;
      console.log(`seed ${seed}: ${acked} acked, ${JSON.stringify(x.failed)}, ${seen.cuts} cuts, ${seen.crashes} crashes, ${seen.moves.size} leaders, ${((Date.now() - t) / 1000).toFixed(1)} s ${x.problems.length ? `\n  ${x.problems.slice(0, 5).join("\n  ")}` : ""}`);
    } catch (e) {
      total.bad++;
      console.log(`seed ${seed}: ${(e as Error).stack?.slice(0, 600)}`);
    }
  }
  console.log(JSON.stringify(total));
}
