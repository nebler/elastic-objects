/**
 * Regression tests for review round 3 (`reviews/round1.md`): attacks on the
 * mechanisms that round 2 added. Each failed on commit 233f2d8.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { type ElasticDef, defineCore, lattice } from "../src/core/define.js";
import { readonly } from "../src/core/guard.js";
import { Leader } from "../src/core/leader.js";
import type { Outcome } from "../src/core/node.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { TicketSale } from "./sale.js";
import { Register } from "./objects.js";

/** Copies and leader stay where the test puts them. */
const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };

async function on<T>(def: ElasticDef, opts: SimOptions, f: (w: SimWorld) => Promise<T>): Promise<T> {
  const w = new SimWorld(def, { seed: 7, ...opts });
  return w.run(() => f(w), 1e9);
}
const leader = (w: SimWorld) =>
  [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;
const value = (o: Outcome) => (o.ok ? (o.value as any) : o);

// ---- versions ---------------------------------------------------------------

type A = { count: Record<string, number> };
const CountV1 = defineCore<A>({
  name: "Count",
  state: () => ({ count: {} }),
  join: (a, b) => (lattice.maxMap(a.count, b.count), a),
  read: { get: (s) => lattice.sum(s.count) },
  merge: { inc: (s, _a, c) => ({ count: { [c.replica]: (s.count[c.replica] ?? 0) + 1 } }) },
});
/** The field is renamed: what `version` and `migrate` are for. */
const CountV2 = defineCore<{ hits: Record<string, number> }>({
  name: "Count",
  version: 2,
  migrate: (old) => ({ hits: old.count ?? {} }),
  state: () => ({ hits: {} }),
  join: (a, b) => (lattice.maxMap(a.hits, b.hits), a),
  read: { get: (s) => lattice.sum(s.hits) },
  merge: { inc: (s, _a, c) => ({ hits: { [c.replica]: (s.hits[c.replica] ?? 0) + 1 } }) },
});
/** The same name, now a nested map per user. An old `join` throws on it, and the new one throws on the old. */
const CountV3 = defineCore<{ count: { by: Record<string, Record<string, number>> } }>({
  name: "Count",
  version: 3,
  migrate: (old) => ({ count: { by: { all: old.count ?? old.hits ?? {} } } }),
  state: () => ({ count: { by: {} } }),
  join(a, b) {
    for (const k of Object.keys(b.count.by)) lattice.maxMap(lattice.child(a.count.by, k), b.count.by[k]!);
    return a;
  },
  read: { get: (s) => Object.values(s.count.by).reduce((n, m) => n + lattice.sum(m), 0) },
  merge: { inc: (s, _a, c) => ({ count: { by: { all: { [c.replica]: (s.count.by.all?.[c.replica] ?? 0) + 1 } } } }) },
});
/** Version 1, but its join is picky, as one over sets or arrays would be. */
const CountV1strict = defineCore<A>({
  ...CountV1.spec,
  join: (a, b) => {
    for (const n of Object.values(b.count)) if (typeof n !== "number") throw new Error("not a number");
    return CountV1.join(a, b);
  },
});

describe("versions", () => {
  it("a field can be renamed or removed with version and migrate", () =>
    on(CountV1, { config: PIN }, async (w) => {
      await w.client.create({});
      for (let i = 0; i < 5; i++) await w.client.call("us-east", "inc", {});
      w.upgrade(leader(w).name, CountV2);
      await w.clock.sleep(1000);
      const c = w.router({ def: CountV2 });
      expect(value(await c.call("us-east", "get", {}))).toBe(5);
      expect((await c.call("us-east", "inc", {})).ok).toBe(true);
      expect(value(await c.call("us-east", "get", {}))).toBe(6);
    }));

  it("an upgraded copy migrates what an older leader sends, and does not crash on it", () =>
    on(CountV1, { config: PIN }, async (w) => {
      await w.client.create({});
      const eu = await leader(w).spawnCopy("eu");
      for (let i = 0; i < 5; i++) await w.client.call("eu", "inc", {});
      await w.clock.sleep(500);
      const old = leader(w).name;
      w.upgrade(eu, CountV3);
      w.def = CountV3;
      await w.clock.sleep(1000);
      const before = w.crashes;
      const c = w.router({ def: CountV3 });
      expect(value(await c.call("eu", "get", {}))).toBe(5);
      for (let i = 0; i < 5; i++) expect((await c.call("eu", "inc", {})).ok).toBe(true);
      await w.client.call("us-east", "inc", {}); // old code at the old leader, sent to the copy as a delta
      await w.clock.sleep(2000);
      expect(value(await c.call("eu", "get", {}))).toBe(11);
      const asia = await leader(w).spawnCopy("asia"); // new code, started by the old leader
      expect(w.nodes.get(asia)!.constructor).toBe(Copy);
      await c.topology(true);
      expect(value(await c.call("asia", "get", {}))).toBe(6); // eu keeps its five back until the leader is upgraded
      expect(w.crashes).toBe(before);
      w.upgrade(old, CountV3);
      await w.clock.sleep(3000);
      for (const r of ["us-east", "eu", "asia"]) expect(value(await c.call(r, "get", {})), r).toBe(11);
    }));

  it("an old copy does not join state of a newer version; it forwards", () =>
    on(CountV1strict, { config: PIN }, async (w) => {
      await w.client.create({});
      await leader(w).spawnCopy("eu");
      for (let i = 0; i < 5; i++) await w.client.call("eu", "inc", {});
      await w.clock.sleep(500);
      const c = w.router({ def: CountV3 });
      w.upgrade(leader(w).name, CountV3);
      await w.clock.sleep(1000);
      const before = w.crashes;
      for (let i = 0; i < 5; i++) expect((await c.call("us-east", "inc", {})).ok).toBe(true);
      await w.clock.sleep(2000);
      for (let i = 0; i < 5; i++) expect((await w.client.call("eu", "inc", {})).ok, `inc ${i}`).toBe(true);
      expect(value(await w.client.call("eu", "get", {}))).toBe(15);
      expect(w.crashes).toBe(before);
    }));

  it("three versions at once lose nothing", () =>
    on(CountV1strict, { config: PIN }, async (w) => {
      await w.client.create({});
      const [eu, asia] = [await leader(w).spawnCopy("eu"), await leader(w).spawnCopy("asia")];
      await w.client.topology(true);
      const c = w.router({ def: CountV3 });
      let acked = 0;
      const load = async () => {
        for (let i = 0; i < 20; i++) for (const r of ["us-east", "eu", "asia"]) if ((await c.call(r, "inc", {})).ok) acked++;
        await w.clock.sleep(500);
      };
      await load();
      w.upgrade(eu, CountV3);
      await load();
      w.upgrade(leader(w).name, CountV2); // leader 2, eu 3, asia 1
      await load();
      w.upgrade(asia, CountV2);
      await load();
      w.def = CountV3; // the next leader is newer than both the old one and asia
      await w.client.moveLeader("sa");
      await load();
      w.upgrade(asia, CountV3);
      await load();
      await w.clock.sleep(3000);
      expect(acked).toBe(360);
      expect(value(await c.call("sa", "get", {}))).toBe(360);
      expect(await c.audit()).toMatchObject({ consistent: true });
    }));
});

describe("recovery", () => {
  it("a node that fails to recover many times still finds its whole log", () =>
    on(Register, { config: PIN }, async (w) => {
      await w.client.create({});
      const incr = async () => value(await w.client.call("us-east", "incr", {})).result;
      for (let i = 1; i <= 50; i++) expect(await incr()).toBe(i);
      const name = leader(w).name;
      w.crash(name, 0);
      // Its first reads of the disk fail, each time after a few rows.
      const node = w.node(name) as any; // it starts reading when we next yield
      const get = node.deps.storage.get;
      let left = 30;
      node.journal.storage = { ...node.deps.storage, get: (k: string) => (k.endsWith("/40") && left-- > 0 ? Promise.reject(new Error("disk")) : get(k)) };
      const early = await w.client.call("us-east", "get", {});
      expect(early).toMatchObject({ code: "storage", ran: "no" });
      for (let i = 0; i < 40; i++) await w.client.call("us-east", "get", {});
      expect(left).toBeLessThanOrEqual(0);
      expect(await incr()).toBe(51); // it answered 33, and had forgotten the other ops
    }));

  it("old code refuses newer state however often it is asked", () =>
    on(CountV1, { config: PIN }, async (w) => {
      await w.client.create({});
      const plus = defineCore<any>({
        ...CountV1.spec,
        state: () => ({ count: {}, extra: {} }),
        join: (a, b) => (lattice.maxMap(a.count, b.count), lattice.maxMap(a.extra, b.extra), a),
        merge: { ...(CountV1.spec.merge as any), more: (_s: any, a: any) => ({ extra: { [a.k]: 1 } }) },
      });
      const name = leader(w).name;
      w.upgrade(name, plus);
      const c = w.router({ def: plus });
      for (let i = 0; i < 20; i++) expect((await c.call("us-east", "inc", {})).ok).toBe(true);
      expect((await c.call("us-east", "more", { k: "x" })).ok).toBe(true);
      w.upgrade(name, CountV1);
      for (let i = 0; i < 60; i++) expect(await w.client.call("us-east", "inc", {}), `call ${i}`).toMatchObject({ code: "version", ran: "no" });
      w.upgrade(name, plus);
      await w.clock.sleep(500);
      expect(value(await c.call("us-east", "get", {}))).toBe(20);
    }));
});

// ---- tokens -------------------------------------------------------------------

describe("escrow", () => {
  it("tokens on their way back in a lost gossip are not taken for sold", () => {
    let cut = false;
    return on(TicketSale, { config: PIN, fault: (m) => (cut && m.method === "gossip" ? "request" : null) }, async (w) => {
      await w.client.create({ tickets: 10 });
      const eu = await leader(w).spawnCopy("eu");
      await w.clock.sleep(500);
      const copy = w.nodes.get(eu) as Copy;
      cut = true;
      (copy as any).queueReturn({ stock: copy.share().split(copy.share().count) }); // what `excessShare` does with an idle share
      await w.clock.sleep(200);
      const got = [];
      for (let i = 0; i < 10; i++) got.push(value(await w.client.call("us-east", "buy", { userId: "u" })).ticketId);
      expect(new Set(got.filter((t) => t !== undefined)).size).toBe(10);
      cut = false;
      await w.clock.sleep(2000);
      expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 10 });
    });
  });
});

describe("escrow.leaseMs", () => {
  const LEASE = { ...PIN, idleGossipMs: 500, escrow: { leaseMs: 3000 } };
  const sale = async (w: SimWorld) => {
    await w.clock.sleep(120_000); // no clock is before 0
    await w.client.create({ tickets: 40 });
    const eu = await leader(w).spawnCopy("eu");
    await w.clock.sleep(500);
    await w.client.topology(true);
    for (let i = 0; i < 5; i++) expect((await w.client.call("eu", "buy", { userId: "early" })).ok).toBe(true);
    return eu;
  };
  const sellOut = async (w: SimWorld) => {
    const got: number[] = [];
    for (let i = 0; i < 60; i++) {
      const o = await w.client.call("us-east", "buy", { userId: "u" });
      if (value(o).ticketId === undefined) return { got, last: o };
      got.push(value(o).ticketId);
    }
    throw new Error("sold too many");
  };

  it("a dead copy blocks 'sold out' only until its lease is over, with it; for ever without it", async () => {
    for (const lease of [true, false]) {
      await on(TicketSale, { config: lease ? LEASE : { ...LEASE, escrow: {} } }, async (w) => {
        const eu = await sale(w);
        w.crash(eu);
        const { last } = await sellOut(w);
        expect(last, JSON.stringify(last)).toMatchObject({ code: "unreachable", ran: "no" });
        await w.clock.sleep(4000);
        const o = await w.client.call("us-east", "buy", { userId: "late" });
        if (lease) expect(value(o)).toEqual({ soldOut: true });
        else expect(o).toMatchObject({ code: "unreachable", ran: "no" });
        if (!lease) return;
        expect((await w.client.stats()).leader.lapsed).toBeGreaterThan(0);
        w.restart(eu); // its unsold tickets come back
        await w.clock.sleep(3000);
        await sellOut(w);
        expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 40 });
      });
    }
  });

  it("a copy that is cut off sells within its lease and not after, at any clock error, and nothing is sold twice", async () => {
    for (const error of [0, -60_000, 60_000]) {
      await on(TicketSale, { config: LEASE, clockErrorMs: (n) => (n.includes("/copy/") ? error : 0) }, async (w) => {
        const eu = await sale(w);
        // Cut the copy off from the leader; buyers in eu still reach it.
        const inner = w.net.call;
        let split = true;
        (w.net as any).call = (f: string, t: string, m: string, a: unknown) =>
          split && ((t === eu && m !== "op") || (f === "eu" && !t.includes("/copy/"))) ? Promise.reject(new Error("partition")) : inner(f, t, m, a);
        const buy = () => w.net.call<any>("eu", eu, "op", { op: "buy", args: { userId: "eu" }, origin: "eu" });
        const sold = [value(await buy()).ticketId];
        expect(sold[0], `clock error ${error}`).toBeDefined();
        await w.clock.sleep(3000);
        expect(await buy(), `clock error ${error}`).toMatchObject({ code: "unreachable", ran: "no" });
        await w.clock.sleep(1000);
        const { got, last } = await sellOut(w);
        expect(value(last)).toEqual({ soldOut: true });
        split = false;
        await w.clock.sleep(3000);
        const rest = await sellOut(w);
        const all = [...sold, ...got, ...rest.got];
        expect(new Set(all).size).toBe(35);
        expect(all.length).toBe(35);
        expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 40 });
      });
    }
  });
});

// ---- copies that never started ------------------------------------------------

describe("lifecycle", () => {
  it("a copy that never answered its start is forgotten once it can be reached", () => {
    let cut = true;
    return on(TicketSale, { config: PIN, fault: (m) => (cut && m.to.includes("/copy/asia/") ? "request" : null) }, async (w) => {
      await w.client.create({ tickets: 10 });
      await expect(leader(w).spawnCopy("asia")).rejects.toThrow();
      expect((leader(w) as any).unlisted.size).toBe(1);
      cut = false;
      for (let i = 0; i < 20; i++) {
        await w.client.call("us-east", "stock", {});
        await w.clock.sleep(500);
      }
      expect((leader(w) as any).unlisted.size).toBe(0);
      w.crash(leader(w).name, 0); // it used to be asked for by every audit and keyed call, and to hide how old reads are
      await w.clock.sleep(500);
      expect(await w.client.call("us-east", "stock", {})).toMatchObject({ stalenessMs: 0 });
    });
  });

  it("a destroy that arrives late does not remove the object that was made since", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 10 });
      const inner = w.net.call;
      let late: Promise<unknown> | undefined;
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => {
        if (m !== "destroy" || late) return inner(f, t, m, a);
        late = w.clock.sleep(3000).then(() => inner(f, t, m, a));
        return Promise.reject(new Error("gave up"));
      };
      await expect(w.client.destroy()).rejects.toMatchObject({ ran: "unknown" });
      expect(await w.client.destroy()).toEqual({ destroyed: true, silent: [] });
      await w.client.create({ tickets: 20 });
      expect((await w.client.call("us-east", "buy", { userId: "ann" })).ok).toBe(true);
      await late;
      expect(await w.client.audit()).toMatchObject({ minted: 20, spent: 1 });
    }));

  it("a read whose copy is silent is not sent to a leader that does not exist yet", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 10 });
      const eu = await leader(w).spawnCopy("eu");
      const c = w.router();
      expect((await c.call("asia", "stock", {})).ok).toBe(true);
      await c.topology(true);
      w.crash(eu);
      await w.router().destroy();
      const end = await w.router().topology(true);
      const read = c.call("eu", "stock", {}); // on its way to the dead copy
      (c as any).adopt(end); // another call of this router learns of the end first
      expect(await read).toMatchObject({ code: "not_found", ran: "no" });
      expect(w.nodes.has("")).toBe(false);
    }));

  it("a merge costs no more when the leader has been away for long", () =>
    on(Register, { config: PIN }, async (w) => {
      let joined = 0;
      w.def = defineCore<any>({ ...Register.spec, join: (a, b) => ((joined += Object.keys(b.likes).length), Register.join(a, b)), merge: { like: (_s: any, a: any) => ({ v: 0, seq: 0, likes: { [a.k]: 1 } }) } });
      await w.client.create({});
      const eu = await leader(w).spawnCopy("eu");
      await w.clock.sleep(500);
      w.crash(leader(w).name);
      const like = (k: string) => w.net.call<any>("eu", eu, "op", { op: "like", args: { k }, origin: "eu" });
      for (let i = 0; i < 300; i++) await like(`a${i}`);
      joined = 0;
      for (let i = 0; i < 20; i++) expect((await like(`b${i}`)).ok).toBe(true);
      expect(joined / 20).toBeLessThan(60); // three small joins per op, and a share of the gossip attempts; it was 160
    }));

  it("a key belongs to one call: other arguments are refused, not answered with someone else's result", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 10 });
      const a = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" });
      expect(a.ok).toBe(true);
      expect(await w.client.call("us-east", "buy", { userId: "bob" }, { key: "k" })).toMatchObject({ ok: false, code: "bad_argument", ran: "no" });
      expect(await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" })).toMatchObject({ ok: true, replayed: true });
    }));
});

describe("views", () => {
  it("property descriptors do not leak writable state", () => {
    const s = { m: { a: 1 } };
    const v: any = readonly(s);
    expect(() => (Object.getOwnPropertyDescriptor(v, "m")!.value.a = 2)).toThrow(/read-only/);
    expect(s.m.a).toBe(1);
  });
});
