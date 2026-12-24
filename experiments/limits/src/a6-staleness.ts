/** Axis 6: what reads actually see, checked against an omniscient clock. */
import { defineElastic, lattice } from "@rt/define.js";
import { save, SEEDS, table } from "./util.js";
import { LimitWorld, REGIONS, UNIFORM, load, mean, pct, r1 } from "./world.js";

interface Snap { v: number; seq: number; c: Record<string, number> }
const s0 = (): Snap => ({ v: 0, seq: 0, c: {} });
/** `snap` returns the whole counter vector, so a test can tell exactly which acknowledged writes a read missed. */
export const Probe = defineElastic<Snap>({
  name: "Probe",
  state: s0,
  join(a, b) {
    if (b.seq > a.seq) [a.v, a.seq] = [b.v, b.seq];
    lattice.maxMap(a.c, b.c);
    return a;
  },
  read: { snap: (s, _a, ctx) => ({ c: { ...s.c }, v: s.v, replica: ctx.replica }) },
  merge: { add: (s, _a, ctx) => ({ ...s0(), c: { [ctx.replica]: (s.c[ctx.replica] ?? 0) + 1 } }) },
  exclusive: { incr: (s, _a, ctx) => ({ result: s.v + 1, delta: { ...s0(), v: s.v + 1, seq: ctx.seq } }) },
});

const sum = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);

async function observed(gossipMs: number, seed: number, rate = 500) {
  const w = new LimitWorld(Probe, { seed, config: { gossipMs, retireAfterMs: 60_000, leaderMinOpsPerSec: 1e9 } });
  return w.run(async () => {
    await w.client.reset({});
    /** replica -> acknowledgement time of its k-th add */
    const acks: Record<string, number[]> = {};
    const reads: { missed: number; age: number; reported: number; region: string }[] = [];
    let measuring = false;
    const one = async (region: string) => {
      if (w.rand() < 0.3) {
        const o = await w.call(region, "add");
        if (o.ok) (acks[o.served] ??= []).push(w.clock.now());
        return;
      }
      const t = w.clock.now();
      const o = await w.call(region, "snap");
      if (!o.ok || !measuring) return;
      const c = (o.value as any).c as Record<string, number>;
      let missed = 0, oldest = t;
      for (const [r, ts] of Object.entries(acks)) {
        for (let i = c[r] ?? 0; i < ts.length && ts[i]! < t; i++) {
          missed++;
          oldest = Math.min(oldest, ts[i]!);
        }
      }
      reads.push({ missed, age: t - oldest, reported: o.stalenessMs ?? 0, region });
    };
    const go = async (ms: number) => {
      const end = w.clock.now() + ms;
      const ts: Promise<void>[] = [];
      while (w.clock.now() < end) {
        ts.push(one(REGIONS[Math.floor(w.rand() * 5)]!));
        await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
      }
      await Promise.all(ts);
    };
    await go(3000);
    measuring = true;
    await go(6000);
    return reads;
  });
}

/** Sessions of one user, who writes and then looks. */
async function sessions(o: { cpu: number; rate: number; seed: number; gapMs: number }) {
  const w = new LimitWorld(Probe, { seed: o.seed, config: { cpuMs: { read: o.cpu, merge: o.cpu, exclusive: 1, escrow: 1, gossip: 0.05 }, retireAfterMs: 60_000, leaderMinOpsPerSec: 1e9 } });
  return w.run(async () => {
    await w.client.reset({});
    const bg = (ms: number) => load(w, { ms, rate: o.rate, weights: UNIFORM, pick: () => ({ op: w.rand() < 0.7 ? "snap" : "add" }) });
    await bg(6000);
    const n = { merge: 0, mergeBad: 0, ex: 0, exBad: 0, mono: 0, monoBad: 0, monoTotalBad: 0, roam: 0, roamBad: 0 };
    const user = async (i: number) => {
      const r = REGIONS[i % 5]!;
      await w.clock.sleep(i * 20);
      // like, then reload
      const a = await w.call(r, "add");
      const mine = a.ok ? (a as any).served : "";
      const have = a.ok ? w.nodes.get(mine)! : null;
      const k = have ? (have as any).state.c[mine] : 0;
      await w.clock.sleep(o.gapMs);
      const s1 = await w.call(r, "snap");
      if (a.ok && s1.ok) (n.merge++, ((s1.value as any).c[mine] ?? 0) < k && n.mergeBad++);
      // set, then reload
      const x = await w.call(r, "incr");
      await w.clock.sleep(o.gapMs);
      const s2 = await w.call(r, "snap");
      if (x.ok && s2.ok) (n.ex++, (s2.value as any).v < (x.value as any).result && n.exBad++);
      // reload, reload
      const s3 = await w.call(r, "snap");
      if (s2.ok && s3.ok) {
        n.mono++;
        const [p, q] = [(s2.value as any).c, (s3.value as any).c];
        if (sum(q) < sum(p)) n.monoTotalBad++;
        if (Object.keys(p).some((z) => (q[z] ?? 0) < p[z])) n.monoBad++;
      }
      // same user on another network (VPN, travel, second device)
      const s4 = await w.call(REGIONS[(i + 1) % 5]!, "snap");
      if (s3.ok && s4.ok) (n.roam++, sum((s4.value as any).c) < sum((s3.value as any).c) && n.roamBad++);
    };
    await Promise.all([bg(8000), ...Array.from({ length: 300 }, (_, i) => user(i))]);
    return { ...n, copies: w.copies().length };
  });
}

/** Reads from one router at `rate`: how often does it wait for the directory? */
async function router(region: string, rate: number, seed: number) {
  const w = new LimitWorld(Probe, { seed, config: { retireAfterMs: 1e9, scaleDownUtil: -1 } });
  return w.run(async () => {
    await w.client.reset({});
    for (const r of REGIONS) await w.leader().spawnCopy(r);
    const s = await load(w, { ms: Math.max(5000, 400_000 / rate), rate, weights: { [region]: 1 }, pick: () => ({ op: "snap" }) });
    const ms = s.map((q) => q.ms);
    return { p50: pct(ms, 0.5), p99: pct(ms, 0.99), slow: ms.filter((x) => x > 20).length / ms.length };
  });
}

export async function run() {
  const obs = [];
  for (const g of [10, 50, 200, 1000]) {
    const rs = [];
    for (const s of SEEDS) rs.push(...(await observed(g, s)));
    const age = rs.map((r) => r.age);
    obs.push({ "gossip ms": g, "reads missing ≥1 acked write": `${r1(100 * mean(rs.map((r) => (r.missed ? 1 : 0))))}%`, "missed writes p50": pct(rs.map((r) => r.missed), 0.5), "p99": pct(rs.map((r) => r.missed), 0.99), "true staleness p50 ms": Math.round(pct(age, 0.5)), "p99 ms": Math.round(pct(age, 0.99)), "max ms": Math.round(Math.max(...age)), "reported p50": Math.round(pct(rs.map((r) => r.reported), 0.5)), "reported p99": Math.round(pct(rs.map((r) => r.reported), 0.99)), "reads older than reported": `${r1(100 * mean(rs.map((r) => (r.age > r.reported + 1 ? 1 : 0))))}%` });
  }
  table("(a) What reads miss, 500 ops/s (30% merges) over five regions", obs);
  const byRegion = [];
  const rs = [];
  for (const s of SEEDS) rs.push(...(await observed(50, s)));
  for (const r of REGIONS) byRegion.push({ region: r, "true staleness p50 ms": Math.round(pct(rs.filter((x) => x.region === r).map((x) => x.age), 0.5)), "p99 ms": Math.round(pct(rs.filter((x) => x.region === r).map((x) => x.age), 0.99)) });
  table("(b) By reader region, 50 ms gossip", byRegion);

  const ses = [];
  for (const [label, cpu, rate] of [["1 copy per region", 1, 300], ["2+ copies per region", 5, 1500]] as const)
    for (const gapMs of [0, 100, 500]) {
      const q: Awaited<ReturnType<typeof sessions>>[] = [];
      for (const s of SEEDS) q.push(await sessions({ cpu, rate, seed: s, gapMs }));
      const f = (bad: string, all: string) => `${r1((100 * q.reduce((a, r) => a + r[bad as "merge"], 0)) / q.reduce((a, r) => a + r[all as "merge"], 0))}%`;
      ses.push({ setup: `${label} (${q[0]!.copies} total)`, "gap ms": gapMs, "own merge missing": f("mergeBad", "merge"), "own exclusive write missing": f("exBad", "ex"), "reload shows a lower total": f("monoTotalBad", "mono"), "reload lost something seen": f("monoBad", "mono"), "other region shows a lower total": f("roamBad", "roam") });
    }
  table("(c) Anomalies one user would notice (3 × 300 sessions)", ses);

  const rt = [];
  for (const region of ["us-east", "eu", "asia"])
    for (const rate of [1, 5, 20, 100]) {
      const r = await router(region, rate, 1);
      rt.push({ region, "reads/s per router (isolate)": rate, "p50 ms": r1(r.p50), "p99 ms": r1(r.p99), "reads that waited for the directory": `${r1(100 * r.slow)}%` });
    }
  table("(d) A local copy exists, but the router re-fetches the topology every 200 ms", rt);
  save("a6-staleness", { obs, byRegion, ses, rt });
}
