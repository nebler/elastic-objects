/** Findings of review round 3 (`reviews/round3.md`). Each test failed before its fix. */
import { describe, expect, it } from "vitest";
import { type Elastic, settled } from "../src/core/elastic.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { counter, defineElastic, log, quantity } from "../src/index.js";

const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const HOME = "us-east";
const leader = (w: SimWorld) => [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;

const state = { n: counter(), q: quantity(), events: log<number>() };
const Thing = defineElastic({
  name: "Thing",
  state,
  create: (s, p: { q?: number }) => s.q.put(p.q ?? 0),
  methods: ({ read, merge, exclusive }) => ({
    count: read((s) => s.n.peek()),
    add: merge((s, v: number) => (s.n.add(1), s.events.append(v), true)),
    bump: exclusive((s) => s.n.add(1)),
    put: merge((s, n: number) => s.q.put(n)),
    take: merge((s, n: number) => s.q.take(n)?.count ?? null),
    forget: exclusive((s) => s.events.dropWhile(() => true)),
    exact: exclusive({ sees: "acknowledged" }, (s) => s.n.value()),
  }),
});
const on = (opts: SimOptions, f: (w: SimWorld, call: (region: string, op: string, args?: unknown, o?: any) => Promise<any>) => Promise<void>, def: Elastic = Thing) => {
  const w = new SimWorld(def.core, { seed: 1, jitter: 0, ...opts, config: { ...PIN, ...opts.config } });
  return w.run(() => f(w, (r, op, args, o) => w.client.call(r, op, args, o)), 1e9);
};
const start = async (w: SimWorld, q = 0, regions = ["eu"]) => {
  await w.client.create({ q });
  const names: string[] = [];
  for (const r of regions) names.push(await leader(w).spawnCopy(r));
  await w.client.topology(true);
  await w.clock.sleep(300);
  return names;
};

describe("compaction", () => {
  it("a report that arrives after its copy has finished and was compacted away counts nothing twice", () =>
    on({ config: { gossipMs: 200 } }, async (w, call) => {
      const [eu] = await start(w);
      // The answer to `report` is slow; everything else is not.
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = async (f: string, t: string, m: string, a: unknown) => {
        const r = await inner(f, t, m, a);
        if (m === "report") await w.clock.sleep(1500);
        return r;
      };
      for (let i = 0; i < 5; i++) expect(await call("eu", "add", i)).toMatchObject({ ok: true, served: eu });
      const exact = call(HOME, "exact");
      await w.clock.sleep(100);
      leader(w).retireCopy(eu!);
      await w.clock.sleep(800);
      expect(await call(HOME, "forget")).toMatchObject({ value: 5 });
      expect(leader(w).compact(1)).toBeGreaterThan(0);
      expect(await exact).toMatchObject({ value: 5 });
      const s = settled(Thing, (await w.client.audit())!.state);
      expect([s.n.value(), s.events.value()]).toEqual([5, []]);
    }));
});

describe("leader moves", () => {
  it("a copy that missed many moves gets back in touch: sealed leaders learn a shorter way", () => {
    let cut = false;
    return on({ latency: { scale: 2 }, fault: (m) => (cut && m.method === "gossip" && m.from === "eu" ? "request" : null) }, async (w, call) => {
      const [eu] = await start(w);
      cut = true;
      expect(await call("eu", "add", 1)).toMatchObject({ ok: true, served: eu });
      for (let i = 0; i < 14; i++) await w.client.moveLeader(i % 2 ? "sa" : "asia");
      cut = false;
      await w.clock.sleep(30_000);
      expect(leader(w).state.n).toHaveProperty([eu!]);
      const r = await call("eu", "count");
      expect(r).toMatchObject({ ok: true, served: eu, value: 1 });
      expect(r.sinceSyncMs).toBeLessThan(3000);
    });
  });
});

describe("destroy", () => {
  it("stops the copies even if the leader is down, and names what it could not stop", () =>
    on({}, async (w) => {
      const [eu, asia] = await start(w, 0, ["eu", "asia"]);
      const old = w.router();
      for (const r of ["eu", "asia"]) expect(await old.call(r, "add", 1)).toMatchObject({ ok: true });
      const l = leader(w).name;
      w.crash(l);
      w.crash(asia!);
      const { silent } = await w.client.destroy();
      expect(silent.sort()).toEqual([asia, l].sort());
      expect((await old.call("eu", "add", 2)).ok).toBe(false);
      expect(w.nodes.has(eu!)).toBe(true);
    }));
});

describe("idempotency keys", () => {
  it("a full leader does not say 'did not run' for an exclusive call that an older copy may have run as a merge", async () => {
    const Next = defineElastic({ name: "Thing", version: 2, state, create() {}, methods: ({ exclusive }) => ({ add: exclusive((s, _v: number) => (s.n.add(1), true)) }) });
    await on({ config: { gossipMs: 3000, opTimeoutMs: 4000, keys: { max: 1 } } }, async (w, call) => {
      await start(w);
      expect(await call("eu", "add", 1, { key: "a", first: true })).toMatchObject({ ok: true });
      w.upgrade(leader(w).name, Next.core);
      await w.clock.sleep(100);
      const next = w.router({ def: Next.core });
      expect(await next.call(HOME, "add", 1, { key: "b" })).toMatchObject({ ok: true });
      const again: any = await next.call(HOME, "add", 1, { key: "a", timeoutMs: 100 });
      expect(again.ok ? again.replayed : again.ran === "unknown").toBe(true);
    });
  });
});

describe("removed quantities", () => {
  const Without = defineElastic({ name: "Thing", version: 2, removed: ["q"], state: { n: counter(), events: log<number>() }, create() {}, methods: ({ merge }) => ({ add: merge((s, v: number) => (s.n.add(1), s.events.append(v))) }) });
  it("units put by an old copy, or granted to it, do not go back into the pool", () =>
    on({ config: { gossipMs: 2000 } }, async (w, call) => {
      const [eu] = await start(w, 100);
      expect(await call("eu", "put", 7)).toMatchObject({ ok: true });
      w.upgrade(leader(w).name, Without.core);
      await w.clock.sleep(5000);
      w.upgrade(eu!, Without.core);
      await w.clock.sleep(5000);
      leader(w).retireCopy(eu!);
      await w.clock.sleep(5000);
      const a = (await w.client.audit())!;
      expect(a.problems).toEqual([]);
      expect(a.pools.q).toMatchObject({ pool: 0, minted: 107 });
    }));
});
