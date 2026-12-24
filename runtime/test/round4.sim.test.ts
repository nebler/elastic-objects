/** Findings of review round 2 (`reviews/round2.md`), including the probes that a second reviewer left (`reviews/round2-astra/`; their names are in brackets). */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { type Elastic, settled } from "../src/core/elastic.js";
import { size } from "../src/core/escrow.js";
import { KeyTable } from "../src/core/keys.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { counter, defineElastic, each, log, max, quantity, register, set, table } from "../src/index.js";
import { explore, simulate } from "../src/testing.js";

const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const HOME = "us-east";
const leader = (w: SimWorld) => [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;

const Thing = defineElastic({
  name: "Thing",
  state: { n: counter(), q: quantity(), bytes: register(new Uint8Array([0])), tags: register(new Set([1])), events: log<{ at: number }>(), rows: table<number>(), hits: each(counter()), hi: max(-1) },
  create: (s, p: { q?: number }) => s.q.put(p.q ?? 0),
  methods: ({ read, merge, exclusive }) => ({
    count: read((s) => s.n.peek()),
    add: merge((s, _?: unknown) => (s.n.add(1), s.hits.at("x").add(1), true)),
    bump: exclusive((s) => (s.n.add(1), true)),
    pop: exclusive((s, a: number[]) => (s.n.add(1), a.pop() ?? null)),
    put: merge((s, n: number) => s.q.put(n)),
    mint: exclusive((s, n: number) => s.q.put(n)),
    take: merge((s, n: number) => s.q.take(n)?.first ?? null),
    takeArg: merge((s, a: number[]) => s.q.take(a.pop()!)?.count ?? null),
    exact: exclusive({ sees: "acknowledged" }, (s) => ({ left: s.q.value(), got: s.q.take(1)?.first ?? null })),
    corrupt: read((s) => {
      s.bytes.peek().forEach((_, i, all) => ((all as Uint8Array)[i] = 42));
      (s.bytes.peek().valueOf() as Uint8Array)[0] = 42;
    }),
    look: read((s) => ({ byte: s.bytes.peek()[0], tags: s.tags.peek() })),
    log: merge((s, at: number) => s.events.append({ at })),
    expire: exclusive((s, before: number) => ({ n: s.events.dropWhile((e) => e.at < before), left: s.events.peekSize(), seen: s.events.peek().length })),
    events: read((s) => ({ size: s.events.peekSize(), at: s.events.peek().map((e) => e.at).sort((a, b) => a - b) })),
    fill: exclusive((s, n: number) => { for (let i = 0; i < n; i++) s.rows.set(`r${i}`, i); }),
    clear: exclusive((s) => { for (const [k] of [...s.rows.entries()]) if (k !== "r0") s.rows.delete(k); }),
    rows: read((s) => [...s.rows.peekEntries()].length),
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
/** Lose the answer to the first op. */
const loseFirst = () => {
  let lost = false;
  return (m: { method: string }) => (m.method === "op" && !lost ? ((lost = true), "reply" as const) : null);
};
const total = async (w: SimWorld, def: Elastic<any> = Thing) => (settled(def, (await w.client.audit())!.state) as any).n.value();

describe("idempotency keys live as long as the router may repeat a call", () => {
  it("a node that has no room for a key refuses the call instead of forgetting a young one [K8, P2]", () =>
    on({ config: { opTimeoutMs: 2000, keys: { ttlMs: 60_000, max: 50 } } }, async (w, call) => {
      await w.client.create({});
      let ok = 0;
      const outs: any[] = [];
      for (let i = 0; i < 80; i++) {
        const o = await call(HOME, "bump", undefined, { key: `k${i}` });
        outs.push(o);
        if (o.ok) ok++;
      }
      expect(ok).toBe(50);
      expect(outs[60]).toMatchObject({ code: "overloaded", ran: "no", retryable: true });
      for (let i = 0; i < 50; i++) expect(await call(HOME, "bump", undefined, { key: `k${i}` })).toMatchObject({ ok: true, replayed: true });
      await w.clock.sleep(4000); // old enough to be dropped
      expect(await call(HOME, "bump", undefined, { key: "k60" })).toMatchObject({ ok: true });
      expect(await total(w)).toBe(51);
      expect(() => new SimWorld(Thing.core, { config: { keys: { ttlMs: 1000 } } })).toThrow(/twice opTimeoutMs/);
    }));

  it("at many more keyed calls than fit, on copies and at the leader, through a lost reply each, none runs twice", async () => {
    for (let seed = 1; seed <= 5; seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(Thing.core, { seed, config: { ...PIN, opTimeoutMs: 2000, keys: { ttlMs: 60_000, max: 150 } }, fault: () => (!calm && w.rand() < 0.15 ? (w.rand() < 0.5 ? "reply" : "request") : null) });
      await w.run(async () => {
        while (!(await w.client.create({}).then(() => true, () => false)));
        for (const r of ["eu", "asia"]) await leader(w).spawnCopy(r).catch(() => {});
        let ran = 0, maybe = 0, refused = 0;
        const user = async (u: number) => {
          for (let k = 0; k < 40; k++) {
            const o = await w.client.call(["eu", "asia", HOME][u % 3]!, u % 4 ? "add" : "bump", undefined, { key: `${u}-${k}`, first: true });
            if (o.ok) ran++;
            else if (o.ran === "unknown") maybe++;
            else refused++;
            await w.clock.sleep(20);
          }
        };
        await Promise.all(Array.from({ length: 30 }, (_, u) => user(u)));
        calm = true;
        await w.clock.sleep(5000);
        const n = await total(w);
        expect(refused, `seed ${seed}`).toBeGreaterThan(0);
        expect(n, `seed ${seed}`).toBeGreaterThanOrEqual(ran);
        expect(n, `seed ${seed}`).toBeLessThanOrEqual(ran + maybe);
      }, 1e9);
    }
  });

  it("a full leader does not say that a call did not run if a copy may have run it [K12]", () =>
    on({ config: { gossipMs: 3000, opTimeoutMs: 4000, keys: { max: 1 } } }, async (w, call) => {
      await start(w);
      expect(await call("eu", "add", {}, { key: "a", first: true })).toMatchObject({ ok: true });
      expect(await call(HOME, "bump", undefined, { key: "b" })).toMatchObject({ ok: true });
      const again = await call(HOME, "add", {}, { key: "a", timeoutMs: 100 });
      expect(again.ok ? again.replayed : again.ran === "unknown").toBe(true);
    }));

  it("keys keep their age in a leader move, so a move neither fills the table nor revives a key [K4]", () =>
    on({ config: { opTimeoutMs: 400, keys: { ttlMs: 1000, max: 20 } } }, async (w, call) => {
      await w.client.create({});
      for (let i = 0; i < 20; i++) expect((await call(HOME, "bump", undefined, { key: `k${i}` })).ok).toBe(true);
      await w.clock.sleep(850);
      await w.client.moveLeader("eu");
      expect(await call("eu", "bump", undefined, { key: "new" })).toMatchObject({ ok: true });
      await w.clock.sleep(200);
      expect((await call("eu", "bump", undefined, { key: "k19" })).replayed).toBeUndefined();
    }));

  it("a key that was forgotten and used again is young after a restart too [K7]", () =>
    on({ config: { opTimeoutMs: 100, keys: { max: 2 } } }, async (w, call) => {
      await w.client.create({});
      for (const key of ["a", "b", "c", "a"]) {
        expect(await call(HOME, "bump", undefined, { key })).toMatchObject({ ok: true });
        await w.clock.sleep(250);
      }
      w.crash(leader(w).name, 0);
      await w.clock.sleep(100);
      expect(await call(HOME, "bump", undefined, { key: "a" })).toMatchObject({ replayed: true });
      const t = new KeyTable({ ttlMs: 1e6, max: 2, keepMs: 0 });
      const at = (n: number) => ({ op: "x", at: n, out: { ok: true as const, value: n, served: "" } });
      t.load([["a", at(1)], ["b", at(2)], ["c", at(3)], ["a", at(4)]]);
      const young = new KeyTable({ ttlMs: 1e6, max: 2, keepMs: 10 });
      for (const k of ["a", "b", "c"]) young.set(k, at(0), 0); // as gossip may bring them
      expect([young.size, young.full(9), young.evicted]).toEqual([3, true, 0]);
      expect([young.full(10), young.size]).toEqual([false, 2]);
      expect([t.get("a", 5)?.at, t.get("b", 5), t.get("c", 5)?.at]).toEqual([4, undefined, 3]);
    }));

  it("the router repeats a call only as long as keys are sure to be kept, however long the caller waits", () => {
    let sent: number[] = [];
    return on({ config: { opTimeoutMs: 1000 }, fault: (m) => (m.method === "op" ? "reply" : null) }, async (w) => {
      await w.client.create({});
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => (m === "op" && sent.push(w.clock.now()), inner(f, t, m, a));
      const t0 = w.clock.now();
      expect(await w.client.call(HOME, "bump", undefined, { key: "k", timeoutMs: 60_000 })).toMatchObject({ ran: "unknown" });
      expect(sent.length).toBeGreaterThan(2);
      expect(Math.max(...sent) - t0).toBeLessThan(1300);
      sent = [];
      expect(await total(w)).toBe(1);
    });
  });

  it("an object and an array of pairs are different arguments [K2]", () =>
    on({}, async (w, call) => {
      await w.client.create({});
      expect(await call(HOME, "add", { x: 1 }, { key: "k" })).toMatchObject({ ok: true });
      expect(await call(HOME, "add", [["x", 1]], { key: "k" })).toMatchObject({ code: "bad_argument", ran: "no" });
    }));
});

describe("calls", () => {
  it("a router that takes a write for a read is refused, so it cannot repeat it [K3, K9]", async () => {
    const Old = defineElastic({ name: "R", state: { n: counter() }, create() {}, methods: ({ read }) => ({ add: read((s) => s.n.peek()) }) });
    const merged = defineElastic({ name: "R", version: 2, state: { n: counter() }, create() {}, methods: ({ merge }) => ({ add: merge((s) => (s.n.add(1), s.n.peek())) }) });
    const ordered = defineElastic({ name: "R", version: 2, state: { n: counter() }, create() {}, methods: ({ exclusive }) => ({ add: exclusive((s) => s.n.add(1)) }) });
    for (const next of [merged, ordered] as Elastic[]) {
      for (const copy of [false, true]) {
        await on({ fault: loseFirst() }, async (w, call) => {
          await w.client.create({});
          const at = copy ? await leader(w).spawnCopy("eu") : leader(w).name;
          await w.client.topology(true);
          w.upgrade(leader(w).name, next.core);
          if (copy) w.upgrade(at, next.core);
          await w.clock.sleep(1500);
          expect(await call(copy ? "eu" : HOME, "add", {}, { key: "a" })).toMatchObject({ code: "version" });
          expect(await total(w, next)).toBe(0);
        }, Old);
      }
    }
  });

  it("a keyed merge that a copy has not reported counts after the method became exclusive [K10]", async () => {
    const Next = defineElastic({ name: "Thing", version: 2, state: Thing.state, create() {}, methods: ({ exclusive }) => ({ add: exclusive((s, _?: unknown) => (s.n.add(1), true)) }) });
    await on({ config: { gossipMs: 3000 } }, async (w, call) => {
      await start(w);
      expect(await call("eu", "add", {}, { key: "k", first: true })).toMatchObject({ ok: true });
      w.upgrade(leader(w).name, Next.core);
      await w.clock.sleep(100);
      expect(await w.router({ def: Next.core }).call(HOME, "add", {}, { key: "k" })).toMatchObject({ ok: true, replayed: true });
      expect(await total(w, Next)).toBe(1);
      // Once the copy runs the new code and has said so, a key is free again for an exclusive method.
      w.upgrade([...w.nodes.keys()].find((n) => n.includes("/copy/"))!, Next.core);
      await w.clock.sleep(7000);
      const t0 = w.clock.now();
      expect(await w.router({ def: Next.core }).call(HOME, "add", {}, { key: "k2" })).toMatchObject({ ok: true });
      expect(w.clock.now() - t0).toBeLessThan(20);
    });
  });

  it("the deadline covers the first look into the directory [K5]", () =>
    on({}, async (w) => {
      await w.client.create({});
      const t0 = w.clock.now();
      expect(await w.router().call("asia", "bump", undefined, { timeoutMs: 10 })).toMatchObject({ code: "timeout", ran: "no" });
      expect(w.clock.now() - t0).toBeLessThanOrEqual(10);
    }));

  it("one call never runs in two lives of an object [K6]", () =>
    on({ fault: loseFirst() }, async (w, call) => {
      await w.client.create({});
      const op = call(HOME, "bump", undefined, { key: "k" });
      await w.clock.sleep(15);
      expect(await total(w)).toBe(1);
      await w.client.destroy();
      await w.client.create({});
      expect(await op).toMatchObject({ code: "not_found", ran: "unknown", retryable: false });
      expect(await total(w)).toBe(0);
    }));

  it("a method that changes its arguments changes a copy: neither its next run nor its key sees that [A2, A3]", () =>
    on({}, async (w, call) => {
      await start(w, 20);
      expect(await call("eu", "takeArg", [10])).toMatchObject({ ok: true, value: 10 });
      expect(await call(HOME, "pop", [7], { key: "k" })).toMatchObject({ ok: true, value: 7 });
      expect(await call(HOME, "pop", [7], { key: "k" })).toMatchObject({ value: 7, replayed: true });
    }));

  it("a callback cannot reach stored bytes, and stored sets can be read [A1]", () =>
    on({}, async (w, call) => {
      await w.client.create({});
      await call(HOME, "corrupt");
      expect(await call(HOME, "look")).toMatchObject({ value: { byte: 0, tags: new Set([1]) } });
    }));
});

describe("quantities", () => {
  it("a refund that could not be reported is not answered with 'none left' where it was made [Q3]", () => {
    let cut = false;
    return on({ fault: (m) => (cut && m.method === "gossip" ? "request" : null) }, async (w, call) => {
      await start(w);
      cut = true;
      expect(await call("eu", "put", 1)).toMatchObject({ ok: true });
      expect(await call("eu", "take", 1)).toMatchObject({ code: "unreachable", ran: "no" });
      cut = false;
      expect(await call("eu", "take", 1)).toMatchObject({ value: 0 });
    });
  });

  it("a method that sees everything acknowledged can take the units it sees [Q5]", () =>
    on({ config: { gossipMs: 2000 } }, async (w, call) => {
      await start(w);
      expect(await call("eu", "put", 1)).toMatchObject({ ok: true });
      expect(await call(HOME, "exact")).toMatchObject({ value: { left: 1, got: 0 } });
      await w.clock.sleep(3000);
      expect(await w.client.audit()).toMatchObject({ consistent: true, minted: 1, spent: 1 });
    }));

  it("a copy that was told 'none left' says so for at most exhaustedBackoffMs more [Q1]", () =>
    on({}, async (w, call) => {
      await start(w, 0, [HOME]);
      expect(await call(HOME, "take", 1)).toMatchObject({ value: null });
      expect(await call(HOME, "mint", 1)).toMatchObject({ ok: true });
      await w.clock.sleep(100);
      expect(await call(HOME, "take", 1)).toMatchObject({ value: 0 });
    }));

  it("ranges near the largest serial are counted exactly [Q6]", () => {
    const hi = Number.MAX_SAFE_INTEGER;
    expect(size([[0, 2], [hi - 1, hi]])).toBe(3);
  });
});

describe("versions", () => {
  const V1 = defineElastic({ name: "V", state: { one: counter(), q: quantity(), n: counter() }, create: (s) => (s.one.add(1), s.q.put(10)), methods: () => ({}) });
  const at = async (w: SimWorld, def: Elastic) => (w.upgrade([...w.nodes.keys()].find((n) => n.includes("/leader/"))!, def.core), await w.clock.sleep(100));

  it("a deploy that skips a version does not lose a renamed field without a word [V1]", () =>
    on({}, async (w) => {
      await w.client.create({});
      const state = { three: counter(), q: quantity(), n: counter() };
      const V3 = defineElastic({ name: "V", version: 3, renamed: { three: "two" }, state, create() {}, methods: ({ read }) => ({ get: read((s) => s.three.peek()) }) });
      await at(w, V3);
      expect(await w.router({ def: V3.core }).call(HOME, "get", {})).toMatchObject({ code: "version", ran: "no", detail: expect.stringMatching(/one of version 1 is neither in `renamed` nor in `removed`/) });
      const fixed = defineElastic({ name: "V", version: 3, renamed: { three: ["one", "two"] }, state, create() {}, methods: ({ read }) => ({ get: read((s) => s.three.peek()) }) });
      await at(w, fixed);
      expect(await w.router({ def: fixed.core }).call(HOME, "get", {})).toMatchObject({ value: 1 });
    }, V1));

  it("the units of a removed quantity do not come back with a later field of that name [V2]", () =>
    on({}, async (w) => {
      await w.client.create({});
      const V2 = defineElastic({ name: "V", version: 2, removed: ["q", "one"], state: { n: counter() }, create() {}, methods: ({ exclusive }) => ({ write: exclusive((s) => s.n.add(1)) }) });
      const V3 = defineElastic({ name: "V", version: 3, state: { q: quantity(), n: counter() }, create() {}, methods: ({ merge }) => ({ take: merge((s) => s.q.take(1)?.first ?? null) }) });
      await at(w, V2);
      expect(await w.router({ def: V2.core }).call(HOME, "write", {})).toMatchObject({ ok: true });
      await at(w, V3);
      expect(await w.router({ def: V3.core }).call(HOME, "take", {})).toMatchObject({ value: null });
      expect(await w.client.audit()).toMatchObject({ consistent: true });
    }, V1));

  it("removed and renamed are checked when the object is defined", () => {
    const make = (o: object) => () => defineElastic({ name: "V", state: { a: counter() }, create() {}, methods: () => ({}), ...o } as any);
    expect(make({ removed: ["b"] })).toThrow(/raise version/);
    expect(make({ version: 2, removed: ["a"] })).toThrow(/still a field/);
    expect(make({ version: 2, removed: ["b"], renamed: { a: "b" } })).toThrow(/one field only/);
    expect(make({ async create() {} })).toThrow(/synchronous/);
    expect(make({ methods: ({ read }: any) => ({ m: read(async () => 1) }) })).toThrow(/synchronous/);
    expect(() => register(() => 1)).toThrow(/cannot hold a function/);
  });

  const Next = defineElastic({ name: "Thing", version: 2, state: Thing.state, create() {}, methods: ({ merge, read }) => ({ add: merge((s) => s.n.add(1)), count: read((s) => s.n.peek()) }) });
  it("a heartbeat from an older leader does not stop an upgraded copy [V3]", () =>
    on({ config: { idleGossipMs: 500 } }, async (w) => {
      const [eu] = await start(w);
      w.upgrade(eu!, Next.core);
      await w.clock.sleep(1500);
      w.crash(leader(w).name);
      expect(await w.router({ def: Next.core }).call("eu", "add", {})).toMatchObject({ ok: true, served: eu });
    }));

  it("a write that a copy keeps back for a newer leader counts in the staleness bound [F2]", () =>
    on({ config: { gossipMs: 100, idleGossipMs: 300 } }, async (w, call) => {
      const [eu] = await start(w);
      w.upgrade(eu!, Next.core);
      await w.clock.sleep(400);
      expect(await w.router({ def: Next.core }).call("eu", "add", {})).toMatchObject({ ok: true, served: eu });
      await w.clock.sleep(2000);
      const r = await call(HOME, "count", {});
      expect(r.value).toBe(0);
      expect(r.stalenessMs).toBeGreaterThanOrEqual(2000);
      w.upgrade(leader(w).name, Next.core);
      await w.clock.sleep(1500);
      expect(await w.router({ def: Next.core }).call(HOME, "count", {})).toMatchObject({ value: 1 });
    }));
});

describe("storage and tools", () => {
  it("destroy deletes every part of a large log row, also after a checkpoint and a restart [D2]", () => {
    const Notes = defineElastic({ name: "Notes", state: { l: log<string>() }, create() {}, methods: ({ exclusive }) => ({ add: exclusive((s, t: string) => s.l.append(t)) }) });
    return on({}, async (w, call) => {
      await w.client.create({});
      const l = leader(w).name;
      await call(HOME, "add", "z".repeat(510_000) + "tail-marker");
      await call(HOME, "add", "x");
      w.crash(l, 0);
      await w.clock.sleep(100);
      await w.client.destroy();
      await w.clock.sleep(300);
      expect([...(w as any).disks.get(l).keys()]).toEqual(["j/ckpt"]);
    }, Notes);
  });

  it("-0 and 0 are one value [L1]", () => {
    const c = defineElastic({ name: "Z", state: { m: max(-1) }, create() {}, methods: ({ merge }) => ({ offer: merge((s, x: number) => s.m.raise(x)) }) }).core;
    const d = (x: number) => c.write("offer", c.state(), x, { replica: "a", origin: "eu", region: "eu", now: 0 }, null!).delta;
    expect(d(-0)).toEqual(d(0));
  });

  it("explore can print and compare every value that state can hold [L3]", async () => {
    const Big = defineElastic({ name: "Big", state: { l: log<bigint>(), s: set<number>() }, create() {}, methods: ({ merge }) => ({ push: merge((s, n: bigint) => { if (!s.l.peekSize()) s.l.append(n); }) }) });
    const r = await explore(Big, { params: undefined, calls: { push: () => 1n }, runs: 0 });
    expect(r.ok).toBe(false);
    expect(r.report).toContain("push(1n)");
  });
});

describe("state shrinks", () => {
  it("dropWhile forgets old records everywhere, and a late or repeated delta does not bring them back", () =>
    on({}, async (w, call) => {
      const [eu] = await start(w, 0, ["eu", "asia"]);
      const inner = w.net.call.bind(w.net) as any;
      const late: any[] = [];
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => (m === "gossip" && late.push([f, t, m, structuredClone(a)]), inner(f, t, m, a));
      for (let i = 1; i <= 20; i++) await call(["eu", "asia", HOME][i % 3]!, "log", i);
      await w.clock.sleep(2000);
      expect(await call(HOME, "expire", 11)).toMatchObject({ value: { n: 10, left: 10, seen: 10 } });
      for (const [f, t, m, a] of late) await inner(f, t, m, a);
      await call("eu", "log", 21);
      w.crash(eu!, 0);
      w.crash(leader(w).name, 0);
      await w.clock.sleep(2000);
      for (const r of ["eu", "asia", HOME]) expect((await call(r, "events")).value, r).toEqual({ size: 11, at: [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21] });
      expect(Object.keys(leader(w).state.events).filter((k) => k[0] !== "#")).toHaveLength(11);
      expect(await call(HOME, "expire", 1e9)).toMatchObject({ value: { n: 11, left: 0, seen: 0 } });
    }));

  it("joins of logs with dropped records are commutative, associative and idempotent", () => {
    const { join, state } = Thing.core;
    const j = (a: any, b: any) => join(structuredClone(a), structuredClone(b));
    const rand = new SimWorld(Thing.core, { seed: 9 }).rand;
    const some = () => {
      const events: any = {};
      for (const w of ["a#x", "b"]) {
        const n = Math.floor(rand() * 5);
        for (let i = 1; i <= n; i++) if (rand() < 0.7) events[`${w}#${i}`] = { at: i };
        if (n) events[`#${w}`] = n;
        if (rand() < 0.4) {
          const cut = 1 + Math.floor(rand() * 5);
          events[`##${w}`] = cut;
          for (let i = 1; i <= cut; i++) delete events[`${w}#${i}`];
        }
      }
      return { ...(state() as any), events };
    };
    for (let i = 0; i < 2000; i++) {
      const [a, b, c] = [some(), some(), some()];
      expect(j(a, b)).toEqual(j(b, a));
      expect(j(j(a, b), c)).toEqual(j(a, j(b, c)));
      expect(j(a, a)).toEqual(a);
    }
  });

  it("the leader compacts slots of finished writers and markers of deleted rows, by itself", () =>
    on({ config: { ...PIN } }, async (w, call) => {
      await start(w, 5);
      await call(HOME, "fill", 200);
      await call(HOME, "clear");
      await call("eu", "add", {});
      await w.clock.sleep(1000);
      expect(Object.keys(leader(w).state.rows)).toHaveLength(200);
      for (let i = 0; i < 2000; i++) await call(HOME, "bump");
      await w.clock.sleep(1500);
      expect(Object.keys(leader(w).state.rows)).toHaveLength(1);
      expect(Object.keys((w.nodes.get([...w.nodes.keys()].find((n) => n.includes("/copy/"))!) as Copy).state.rows)).toHaveLength(1);
      expect((await call("eu", "rows")).value).toBe(1);
      await call(HOME, "fill", 3);
      await w.clock.sleep(1500);
      expect((await call("eu", "rows")).value).toBe(3);
      expect(await w.client.audit()).toMatchObject({ consistent: true });
    }), 60_000);

  it("compaction at any moment loses and doubles nothing, under loss, late messages, crashes, moves and copies that come and go", async () => {
    let folded = 0;
    let compared = 0;
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 10); seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(Thing.core, { seed, latency: { scale: [0.3, 1, 2][seed % 3] }, config: { retireAfterMs: 700, spawnOpsPerSec: 4, leaderCooldownMs: 1500, gossipMs: [20, 50, 200][seed % 3] }, fault: () => (!calm && w.rand() < 0.03 ? (w.rand() < 0.5 ? "request" : "reply") : null) });
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => {
        if (!calm && m === "gossip" && w.rand() < 0.1) {
          const again = structuredClone(a);
          void w.clock.sleep(w.rand() * 4000).then(() => inner(f, t, m, again)).catch(() => {});
        }
        return inner(f, t, m, a);
      };
      await w.run(async () => {
        while (!(await w.client.create({ q: 200 }).then(() => true, () => false)));
        const ok = { add: 0, log: 0, put: 0, take: 0 };
        const maybe = { add: 0, log: 0, put: 0, take: 0 };
        let dropped = 0;
        const stop = w.clock.now() + 8000;
        const user = async (u: number) => {
          while (w.clock.now() < stop) {
            // Users wander, so that regions fall quiet and their copies finish.
            const region = ["eu", "asia", "sa", "us-west"][Math.floor(w.clock.now() / 1500 + u / 8) % 4]!;
            const op = (["add", "log", "put", "take"] as const)[Math.floor(w.rand() * 4)]!;
            const o = await w.client.call(region, op, op === "log" ? w.clock.now() : 1);
            if (o.ok) (op !== "take" || o.value !== null) && ok[op]++;
            else if (o.ran === "unknown") maybe[op]++;
            await w.clock.sleep(w.rand() * 60);
          }
        };
        const chaos = async () => {
          while (w.clock.now() < stop) {
            await w.clock.sleep(w.rand() * 300);
            const l = leader(w);
            if (l && (l as any).booted) folded += await (l as any).locked(async () => ((l as any).active && !(l as any).movedTo && !(l as any).gate ? l.compact(1) : 0));
            const names = [...w.nodes.keys()];
            if (names.length && w.rand() < 0.15) w.crash(names[Math.floor(w.rand() * names.length)]!, w.rand() * 300);
            if (w.rand() < 0.1) void w.client.moveLeader(["eu", "asia", HOME][Math.floor(w.rand() * 3)]!).catch(() => {});
            if (w.rand() < 0.2) {
              const o = await w.client.call(HOME, "expire", w.clock.now() - 1000, { key: `e${w.clock.now()}` });
              if (o.ok) dropped += (o.value as any).n;
              else if (o.ran === "unknown") maybe.log += 1e6;
            }
          }
        };
        await Promise.all([...Array.from({ length: 12 }, (_, u) => user(u)), chaos()]);
        calm = true;
        const at = `seed ${seed}`;
        // First with copies: they must all follow a compaction that they were not told about.
        await w.clock.sleep(1500);
        while (!(await leader(w)?.spawnCopy("eu").catch(() => ""))) await w.clock.sleep(300);
        await w.client.call(HOME, "bump", undefined);
        ok.add++;
        await (leader(w) as any).locked(async () => leader(w).compact(1));
        await w.client.call("eu", "count", undefined);
        await w.clock.sleep(600);
        const settledCopies = [...w.nodes.values()].filter((n) => n instanceof Copy && (n as any).ready && !(n as any).retired) as Copy[];
        for (const c of settledCopies) await c.gossip();
        for (const c of settledCopies) if (!(c as any).retired) (compared++, expect(c.state, `${at} ${c.name}`).toEqual(leader(w).state));
        await w.clock.sleep(9000);
        const a = (await w.client.audit())!;
        expect(a.problems, at).toEqual([]);
        expect(a.missing, at).toEqual([]);
        const s = settled(Thing, a.state);
        const within = (n: number, op: keyof typeof ok) => {
          expect(n, `${at} ${op}`).toBeGreaterThanOrEqual(ok[op] - (op === "log" && maybe.log >= 1e6 ? 1e6 : 0));
          expect(n, `${at} ${op}`).toBeLessThanOrEqual(ok[op] + maybe[op]);
        };
        within(s.n.value(), "add");
        expect(s.hits.at("x").value(), at).toBe(s.n.value() - 1); // all but the bump
        within(s.events.value().length + dropped, "log");
        within(a.spent, "take");
        within(a.minted - 200, "put");
        expect(s.q.value(), at).toBe(a.minted - a.spent);
      }, 1e9);
    }
    expect(folded).toBeGreaterThan(20);
    expect(compared).toBeGreaterThan(5);
  });
});
