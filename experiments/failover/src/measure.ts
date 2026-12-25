/** The numbers of plan/failover.md. All simulated: real core code, virtual clock, assumed latencies and disk times. */
import { type Config, names } from "../build/src/core/node.js";
import { REGIONS, World, failover, world } from "./world.js";

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;
const f0 = (x: number) => (Number.isFinite(x) ? x.toFixed(0) : "never");
const OFF = failover({ vaults: [] });
type Fo = Config["failover"];

async function warm(w: World, ms = 4000) {
  await w.client.create({ units: 1_000_000 });
  const end = w.clock.now() + ms;
  for (let i = 0; w.clock.now() < end; i++) {
    void w.call(REGIONS[i % 5]!, i % 4 ? "spend" : "bump", `w${i}`);
    await w.clock.sleep(10);
  }
  await w.clock.sleep(1000);
}

/** Cut the leader's region off at t0. When does an exclusive call from elsewhere succeed again? */
async function window(fo: Partial<Fo>, how: "cut" | "crash", seeds: number, escrow: Partial<Config["escrow"]> = {}) {
  const first: number[] = [];
  const spends = { ok: 0, all: 0 };
  let unknown = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const w = world(seed, { failover: { ...OFF, ...fo } as Fo, leaderMinOpsPerSec: 1e9, escrow });
    await w.run(async () => {
      await warm(w, 4000 + 137 * seed);
      if (how === "cut") w.cut.add("us-east");
      else w.crash(w.leader().name);
      const t0 = w.clock.now();
      let back = Infinity;
      const all: Promise<unknown>[] = [];
      for (let i = 0; w.clock.now() < t0 + 20_000; i++) {
        const r = ["us-west", "eu", "asia"][i % 3]!;
        all.push(w.call(r, "bump", `p${i}`).then((o) => { if (o.ok) back = Math.min(back, w.clock.now() - t0); else if (o.ran === "unknown") unknown++; }));
        all.push(w.call(r, "spend", `q${i}`).then((o) => { spends.all++; if (o.ok) spends.ok++; }));
        await w.clock.sleep(25);
      }
      first.push(back);
      await Promise.all(all);
    });
  }
  return `${f0(pct(first, 0))} / ${f0(pct(first, 0.5))} / ${f0(pct(first, 1))} | ${((100 * spends.ok) / spends.all).toFixed(1)}% | ${(unknown / seeds).toFixed(0)}`;
}

/** An object that sleeps when its region is lost. */
async function asleep(seeds: number) {
  const got: number[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const w = world(seed);
    await w.run(async () => {
      await w.client.create({ units: 10 });
      await w.call("eu", "bump", "a");
      await w.clock.sleep(10_000);
      w.cut.add("us-east");
      const t0 = w.clock.now();
      while (!(await w.call("eu", "bump", `b${w.clock.now()}`, { timeoutMs: 1500 })).ok) await w.clock.sleep(50);
      got.push(w.clock.now() - t0);
    });
  }
  return `${f0(pct(got, 0))} / ${f0(pct(got, 0.5))} / ${f0(pct(got, 1))}`;
}

/** Cost and latency in a steady state: `rate` calls a second from all regions, 10% exclusive. */
async function steady(fo: Partial<Fo>, rate: number, exclusive = 0.1) {
  const w = world(7, { failover: { ...OFF, ...fo } as Fo, leaderMinOpsPerSec: 1e9 });
  return w.run(async () => {
    await warm(w);
    const lat: Record<string, number[]> = { bump: [], spend: [], home: [] };
    const [rows, msgs, t0] = [w.storage.rows, w.messages, w.clock.now()];
    const all: Promise<unknown>[] = [];
    let n = 0;
    for (; w.clock.now() < t0 + 20_000; n++) {
      const r = REGIONS[n % 5]!;
      const op = w.rand() < exclusive ? "bump" : "spend";
      const s = w.clock.now();
      all.push(w.call(r, op, `s${n}`).then((o) => { if (o.ok) lat[op === "bump" && r === "us-east" ? "home" : op]!.push(w.clock.now() - s); }));
      await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
    }
    const [dr, dm] = [w.storage.rows - rows, w.messages - msgs];
    await Promise.all(all);
    const l = (k: string) => `${f0(pct(lat[k]!, 0.5))} / ${f0(pct(lat[k]!, 0.99))}`;
    return `${l("home")} | ${l("bump")} | ${l("spend")} | ${(dm / n).toFixed(2)} | ${(dr / n).toFixed(2)}`;
  });
}

async function idle(fo: Partial<Fo>) {
  const w = world(3, { failover: { ...OFF, ...fo } as Fo });
  return w.run(async () => {
    const at = () => [w.messages, w.storage.rows, w.ticks];
    const diff = (a: number[], b: number[]) => a.map((x, i) => x - b[i]!).join(" / ");
    const a = at();
    await w.client.create({ units: 10 });
    await w.clock.sleep(10_000);
    const b = at();
    await w.call("eu", "bump", "x");
    await w.clock.sleep(10_000);
    const c = at();
    await w.clock.sleep(3_600_000);
    return `${diff(b, a)} | ${diff(c, b)} | ${diff(at(), c)}`;
  }, 1e8);
}

/** One region with a copy is destroyed, disks and all. How much stock can be sold again, and when? */
async function lost(witnessCopies: boolean, horizonMs: number, seeds: number, rate = 100) {
  const [held, back, when]: number[][] = [[], [], []];
  for (let seed = 1; seed <= seeds; seed++) {
    const w = world(seed, { failover: failover({ witnessCopies }), leaderMinOpsPerSec: 1e9, escrow: { horizonMs, lowWaterMs: horizonMs * 0.3 } });
    await w.run(async () => {
      await w.client.create({ units: 1_000_000 });
      const end = w.clock.now() + 8000 + 91 * seed;
      for (let i = 0; w.clock.now() < end; i++) void w.call("asia", "spend", `a${i}`), await w.clock.sleep(1000 / rate);
      const c = w.copies("asia")[0]!;
      held!.push(c.share().count);
      w.destroyRegion("asia");
      const t0 = w.clock.now();
      const book = () => Object.entries(((w.leader() as any).stats().pools.units ?? (w.leader() as any).stats()).shares as Record<string, number>).filter(([r]) => r === "asia").reduce((n, [, x]) => n + x, 0);
      let t = Infinity;
      while (w.clock.now() < t0 + 30_000 && t === Infinity) (await w.clock.sleep(100)), book() === 0 && (t = w.clock.now() - t0);
      back!.push(t < Infinity ? c.share().count : 0);
      when!.push(t);
    });
  }
  return `${f0(pct(held!, 0.5))} / ${f0(pct(held!, 1))} | ${witnessCopies ? "all" : "none"} | ${f0(pct(when!, 0.5))}`;
}

const N = Number(process.env.SEEDS ?? 20);
const say = (s: string) => console.log(s);
const only = process.argv[2];
const part = async (id: string, f: () => Promise<void>) => (!only || only === id) && (await f());
await part("window", async () => {
  say(`\nLeader's region cut off (${N} seeds). First exclusive success after, ms: min / median / max | spends ok in the 20 s after | exclusive calls that end as unknown, per run`);
  say(`today | ${await window({}, "cut", Math.min(N, 5))}`);
  for (const [leaseMs, heartbeatMs, detectMs] of [[5000, 1500, 1000], [3000, 1000, 1000], [1500, 500, 500]] as const) say(`lease ${leaseMs} | ${await window({ ...failover(), leaseMs, heartbeatMs, detectMs }, "cut", N)}`);
  say(`lease 3000, only the leader is lost | ${await window(failover(), "crash", N)}`);
  say(`lease 3000, five vaults | ${await window({ ...failover(), vaults: ["us-east", "us-west", "eu", "sa", "asia"] }, "cut", N)}`);
  say(`lease 3000, shares for 15 s of demand | ${await window(failover(), "cut", Math.min(N, 5), { horizonMs: 15_000, lowWaterMs: 8000 })}`);
  say(`today, shares for 15 s of demand | ${await window({}, "cut", Math.min(N, 5), { horizonMs: 15_000, lowWaterMs: 8000 })}`);
  say(`asleep, lease 3000: ${await asleep(N)}`);
});
await part("steady", async () => {
  say("\nSteady state, 10% exclusive. Exclusive from the leader's region p50/p99 ms | from the others | spend | messages per call | rows per call");
  for (const rate of [20, 200, 1000]) {
    say(`today, ${rate}/s | ${await steady({}, rate)}`);
    say(`vaults, ${rate}/s | ${await steady(failover(), rate)}`);
    say(`vaults for copies too, ${rate}/s | ${await steady(failover({ witnessCopies: true }), rate)}`);
  }
});
await part("idle", async () => {
  say("\nMessages / rows / ticks to create | for one exclusive call to a sleeping object, until it sleeps again | in an hour of rest");
  say(`today | ${await idle({})}`);
  say(`vaults | ${await idle(failover())}`);
});
await part("lost", async () => {
  say("\nA region that sells 100/s is destroyed. Units its copy held, median / max | recovered | after ms");
  for (const h of [250, 1000, 5000, 15000]) say(`horizon ${h}, copies unwitnessed | ${await lost(false, h, Math.min(N, 5))}`);
  for (const h of [1000, 15000]) say(`horizon ${h}, copies witnessed | ${await lost(true, h, Math.min(N, 10))}`);
});
void names;
