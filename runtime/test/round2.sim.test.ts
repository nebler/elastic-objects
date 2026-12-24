/**
 * Regression tests for the second review round: `reviews/api-and-primitive.md`,
 * `reviews/platform.md` and `experiments/limits/BUGS.md`. REVIEW.md, "Round 2",
 * maps each finding to its test here.
 */
import { describe, expect, it } from "vitest";
import { Copy } from "../src/core/copy.js";
import { type ElasticDef, defineCore, lattice } from "../src/core/define.js";
import { ElasticError } from "../src/core/errors.js";
import { MAX_TAKE } from "../src/core/escrow.js";
import { detach, readonly } from "../src/core/guard.js";
import { decode, encode } from "../src/core/journal.js";
import { Leader } from "../src/core/leader.js";
import type { Outcome, Topology } from "../src/core/node.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { TicketSale, auditSale, joined, sales } from "./sale.js";
import { Register } from "./objects.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
/** Copies and leader stay where the test puts them. */
const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };

async function on<T>(def: ElasticDef, opts: SimOptions, f: (w: SimWorld) => Promise<T>): Promise<T> {
  const w = new SimWorld(def, { seed: 7, ...opts });
  return w.run(() => f(w), 1e9);
}
const leader = (w: SimWorld) =>
  [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;
const copyIn = (w: SimWorld, region: string) =>
  [...w.nodes.values()].find((x) => x instanceof Copy && x.region === region && (x as any).ready && !(x as any).retired) as Copy;
const held = (a: { pool: number; shares: Record<string, number> }) => a.pool + Object.values(a.shares).reduce((x, y) => x + y, 0);
const ticket = (o: Outcome) => (o.ok ? (o.value as any).ticketId : undefined);
const values = (o: Outcome) => (o.ok ? (o.value as any) : undefined);

/** Orders for several units, with every way to be a bad handler. */
type Orders = { sold: Record<string, number>; notes: Record<string, string> };
const none = (): Orders => ({ sold: {}, notes: {} });
const Orders = defineCore<Orders, { units: number }>({
  name: "Orders",
  state: none,
  join: (a, b) => (lattice.maxMap(a.sold, b.sold), lattice.union(a.notes, b.notes), a),
  read: { sold: (s) => lattice.sum(s.sold), mutate: (s) => void (s.sold.x = 9) },
  merge: {
    note: (_s, a: { key: string; text: any }) => ({ ...none(), notes: { [a.key]: a.text } }),
    asyncNote: (async () => none()) as any,
  },
  exclusive: {
    mint: (_s, a: { n: any; then?: "throw" }, ctx) => {
      ctx.mint(a.n);
      if (a.then) throw new Error("after the mint");
      return { result: ctx.seq };
    },
    bump: (s) => ({ result: ++s.sold.x! }),
  },
  escrow: {
    total: (p) => p.units,
    ops: {
      order: {
        take: (a: { qty: number }) => a.qty,
        apply: (s, a: { qty: number; explode?: boolean }, tokens, ctx) => {
          if (a.explode) throw new Error("bug in the handler");
          return { result: { tokens }, delta: { ...none(), sold: { [ctx.replica]: (s.sold[ctx.replica] ?? 0) + tokens.length } } };
        },
        exhausted: () => ({ soldOut: true }),
      },
    },
  },
});

/** An exact picture of a node: what a failed call must leave alone. */
const picture = (n: any) =>
  encode({ state: n.state, tokens: n.pools ? [...n.pools] : [...n.desks], seq: n.seq, ver: n.ver, logged: n.logged, entries: n.journal.entries, commits: n.journal.stats.commits });

describe("A1: quantities", () => {
  it("a negative mint is refused, so no ticket is sold twice", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 20 });
      expect(await w.client.call("us-east", "addTickets", { n: -5 })).toMatchObject({ ok: false, code: "bad_argument", ran: "no", retryable: false });
      expect((await w.client.call("us-east", "addTickets", { n: 5 })).ok).toBe(true);
      const ids: number[] = [];
      for (let i = 0; i < 40; i++) {
        const t = ticket(await w.client.call("us-east", "buy", { userId: `u${i}` }));
        if (t !== undefined) ids.push(t);
      }
      expect(ids.length).toBe(25);
      expect(new Set(ids).size).toBe(25);
      const a = (await w.client.audit())!;
      expect(auditSale(a.state).ok).toBe(true);
      expect(a).toMatchObject({ consistent: true, minted: 25, spent: 25 });
    }));

  it("a bad order size is refused on copy and leader, and the region goes on selling", () =>
    on(Orders, { config: PIN }, async (w) => {
      await w.client.create({ units: 1000 });
      await leader(w).spawnCopy("eu");
      const bad = [undefined, null, NaN, -3, 0, 1.5, Infinity, "2", {}, 2 ** 53, MAX_TAKE + 1];
      for (const region of ["eu", "us-east"]) {
        for (const qty of bad) {
          expect(await w.client.call(region, "order", { qty }), `${region} ${String(qty)}`).toMatchObject({ ok: false, code: "bad_argument", ran: "no" });
        }
        expect(await w.client.call(region, "order", null)).toMatchObject({ ok: false, code: "threw", ran: "no" });
      }
      for (let i = 0; i < 200; i++) {
        expect(values(await w.client.call("eu", "order", { qty: 1 })).tokens, `order ${i}`).toHaveLength(1);
        await w.clock.sleep(20);
      }
      expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 200 });
    }));

  it("mint takes whole numbers only, and never past the last safe integer", () =>
    on(Orders, {}, async (w) => {
      await w.client.create({ units: 10 });
      for (const n of [NaN, 0.5, -1, "7", undefined, Infinity, 2 ** 53, Number.MAX_SAFE_INTEGER]) {
        expect(await w.client.call("eu", "mint", { n }), String(n)).toMatchObject({ code: "bad_argument", ran: "no" });
      }
      expect((await w.client.call("eu", "mint", { n: 0 })).ok).toBe(true); // "no refund" is a normal answer
      expect(await w.client.audit()).toMatchObject({ minted: 10, consistent: true });
    }));

  it("bad creation parameters create nothing, and a bad reset keeps the old object", () =>
    on(Orders, {}, async (w) => {
      for (const units of [-1, NaN, 2.5, undefined]) await expect(w.client.create({ units })).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
      expect(await w.client.call("eu", "sold", {})).toMatchObject({ code: "not_found", ran: "no" });
      await w.client.create({ units: 5 });
      expect((await w.client.call("eu", "order", { qty: 2 })).ok).toBe(true);
      await expect(w.client.reset({ units: -1 })).rejects.toMatchObject({ code: "bad_argument" });
      expect(values(await w.client.call("eu", "sold", {}))).toBe(2);
    }));
});

describe("A2: handlers are atomic", () => {
  it("a handler that throws leaves state, tokens, mints, seq and journal alone", () =>
    // No borrowing ahead of demand: that would move tokens for reasons of its own.
    on(Orders, { config: { ...PIN, escrow: { lowWaterMs: 0, horizonMs: 0, minChunk: 10 } } }, async (w) => {
      await w.client.create({ units: 100 });
      await leader(w).spawnCopy("eu");
      await w.client.topology(true);
      await w.client.call("eu", "order", { qty: 3 });
      await w.clock.sleep(3000);
      const before = [picture(leader(w)), picture(copyIn(w, "eu"))];
      for (let i = 0; i < 10; i++) {
        for (const r of ["eu", "us-east"]) expect(await w.client.call(r, "order", { qty: 3, explode: true })).toMatchObject({ ok: false, code: "threw", ran: "no", retryable: false });
        expect(await w.client.call("eu", "mint", { n: 10, then: "throw" })).toMatchObject({ code: "threw", ran: "no" });
      }
      expect([picture(leader(w)), picture(copyIn(w, "eu"))]).toEqual(before);
      const a = (await w.client.audit())!;
      expect(a).toMatchObject({ consistent: true, minted: 100, spent: 3 });
      expect(held(a)).toBe(97);
      expect(values(await w.client.call("eu", "mint", { n: 1 })).seq).toBe(1); // the failed ones took no number
    }));

  it("200 malformed buys use up nothing", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 200 });
      for (let i = 0; i < 200; i++) expect((await w.client.call("us-east", "buy", null)).ok).toBe(false);
      expect(ticket(await w.client.call("us-east", "buy", { userId: "honest" }))).toBeDefined();
      expect(await w.client.audit()).toMatchObject({ spent: 1, consistent: true });
    }));

  it("writing to state in place fails loudly, in every class of method", () =>
    on(Orders, {}, async (w) => {
      await w.client.create({ units: 1 });
      expect(await w.client.call("eu", "bump", {})).toMatchObject({ ok: false, code: "threw", ran: "no", detail: expect.stringMatching(/read-only.*handle/) });
      expect(await w.client.call("eu", "mutate", {})).toMatchObject({ ok: false, code: "threw" });
      expect(await w.client.call("eu", "asyncNote", {})).toMatchObject({ code: "threw", ran: "no", detail: expect.stringMatching(/synchronous/) });
      expect((await w.client.audit())!.state).toEqual(none());
    }));

  it("a value the journal cannot store is refused before it restarts the node", () =>
    on(Orders, {}, async (w) => {
      await w.client.create({ units: 1 });
      for (const text of [new Float32Array(1), /x/, new Map([[1, new Float64Array(1)]])]) {
        expect(await w.client.call("us-east", "note", { key: "k", text })).toMatchObject({ code: "bad_argument", ran: "no" });
      }
      expect(w.crashes).toBe(0);
    }));

  it("a join that throws is caught on a trial, and state survives", () => {
    const Picky = defineCore<{ xs: Record<string, number[]> }>({
      name: "Picky",
      state: () => ({ xs: {} }),
      join: (a, b) => {
        for (const k in b.xs) a.xs[k] = [...(a.xs[k] ?? []), ...b.xs[k]!].filter((x, i, l) => l.indexOf(x) === i).sort();
        return a;
      },
      merge: { add: (_s, a: { k: string; x: any }) => ({ xs: { ok: [1], [a.k]: a.x } }) },
    });
    return on(Picky, {}, async (w) => {
      await w.client.create({});
      expect(await w.client.call("eu", "add", { k: "a", x: 5 })).toMatchObject({ code: "threw", ran: "no" }); // 5 is not iterable
      expect((await w.client.audit())!.state).toEqual({ xs: {} });
      expect((await w.client.call("eu", "add", { k: "a", x: [5] })).ok).toBe(true);
      expect(w.crashes).toBe(0);
    });
  });

  it("readonly views cover maps, sets, dates, bytes and arrays; detach copies through them", () => {
    const s = { m: new Map([["a", { n: 1 }]]), t: new Set([1]), d: new Date(5), b: new Uint8Array([1, 2]), l: [{ n: 1 }, { n: 0 }], o: { x: { y: 1 } } };
    const v = readonly(s);
    for (const f of [
      () => (v.o.x.y = 2), () => v.m.set("b", { n: 2 }), () => void (v.m.get("a")!.n = 2), () => v.m.forEach((x) => (x.n = 3)),
      () => [...v.m.values()].map((x) => x.n++), () => v.t.add(2), () => v.d.setTime(1), () => (v.b[0] = 9), () => v.b.fill(0),
      () => v.l.push({ n: 2 }), () => void (v.l[0]!.n = 2), () => v.l.sort((a, b) => a.n - b.n), () => delete (v as any).o, () => Object.assign(v.o, { z: 1 }),
      () => Object.setPrototypeOf(v.o, null), () => Object.freeze(v.l),
    ]) expect(f, String(f)).toThrow(/read-only/);
    v.b.subarray(0, 1)[0] = 77; // a copy
    const plain = { m: new Map([["a", { n: 1 }]]), t: new Set([1]), d: new Date(5), b: new Uint8Array([1, 2]), l: [{ n: 1 }, { n: 0 }], o: { x: { y: 1 } } };
    expect(s).toEqual(plain);
    const c = detach(v);
    expect(c).toEqual(plain);
    c.o.x.y = 5;
    c.m.get("a")!.n = 5;
    expect(s).toEqual(plain);
    expect(v.l.map((x) => x.n)).toEqual([1, 0]);
    expect({ ...v.o }).toEqual({ x: { y: 1 } });
    expect(v.d.getTime()).toBe(5);
  });
});

describe("A3: keys that look like Object.prototype", () => {
  const NASTY = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", "\u0000t"];
  const Totals = defineCore<{ tokens: Record<string, number>; by: Record<string, Record<string, number>> }>({
    name: "Totals",
    state: () => ({ tokens: {}, by: {} }),
    join: (a, b) => {
      lattice.maxMap(a.tokens, b.tokens);
      for (const k in b.by) lattice.maxMap(lattice.child(a.by, k), b.by[k]!);
      return a;
    },
    read: { get: (s, k: string) => s.tokens[k] ?? null },
    merge: { report: (s, k: string) => ({ tokens: { [k]: (s.tokens[k] ?? 0) + 5 }, by: { [k]: { [k]: 1 } } }) },
  });

  it("are stored, read, gossiped and recovered like any other key", () =>
    on(Totals, { config: PIN }, async (w) => {
      await w.client.create({});
      await leader(w).spawnCopy("eu");
      for (const k of [...NASTY, "ann"]) {
        expect(values(await w.client.call("eu", "get", k)), k).toBe(null);
        for (let i = 0; i < 2; i++) expect((await w.client.call("eu", "report", k)).ok).toBe(true);
        expect(values(await w.client.call("eu", "get", k)), k).toBe(10);
      }
      await w.clock.sleep(500);
      const where = [leader(w).name, copyIn(w, "eu").name];
      for (const n of where) {
        w.crash(n, 0);
        await w.clock.sleep(1000);
      }
      for (const r of ["eu", "us-east"]) for (const k of [...NASTY, "ann"]) expect(values(await w.client.call(r, "get", k)), `${r} ${k}`).toBe(10);
      const s = (await w.client.audit())!.state;
      expect(Object.keys(s.tokens).sort()).toEqual([...NASTY, "ann"].sort());
      for (const k of NASTY) expect(Object.keys(s.by[k])).toEqual([k]);
      expect(({} as any).constructor).toBe(Object); // nothing leaked into the real prototype
      expect(Object.keys(Object)).toEqual([]);
    }));

  it("the journal codec keeps a user key that equals its own tag", () => {
    const v = JSON.parse('{"\\u0000t":"Date","v":1,"in":{"\\u0000t":{"\\u0000t":"nope"},"__proto__":3}}');
    const back = decode(encode(v)) as any;
    expect(back).toEqual(v);
    expect(Object.keys(back.in)).toEqual(Object.keys(v.in));
  });
});

// ---- A4 -------------------------------------------------------------------------

interface Post { likes: Record<string, number>; shares?: Record<string, number> }
const PostV1 = defineCore<Post>({
  name: "Post",
  state: () => ({ likes: {} }),
  join: (a, b) => (lattice.maxMap(a.likes, b.likes), a),
  read: { likes: (s) => lattice.sum(s.likes) },
  merge: { like: (s, _a, c) => ({ likes: { [c.replica]: (s.likes[c.replica] ?? 0) + 1 } }) },
});
/** A new field, by an author who did not think of old state. */
const PostV2 = defineCore<Required<Post>>({
  name: "Post",
  state: () => ({ likes: {}, shares: {} }),
  join: (a, b) => (lattice.maxMap(a.likes, b.likes), lattice.maxMap(a.shares, b.shares), a),
  read: { likes: (s) => lattice.sum(s.likes), shares: (s) => lattice.sum(s.shares) },
  merge: {
    like: (s, _a, c) => ({ likes: { [c.replica]: (s.likes[c.replica] ?? 0) + 1 }, shares: {} }),
    share: (s, _a, c) => ({ likes: {}, shares: { [c.replica]: (s.shares[c.replica] ?? 0) + 1 } }),
  },
});
/** `likes` now counts by user, in a nested map: same name, new meaning, so the version goes up. */
const PostV3 = defineCore<{ likes: { old: Record<string, number>; by: Record<string, true> }; shares: Record<string, number> }>({
  name: "Post",
  version: 2,
  migrate: (old) => ({ ...old, likes: { old: old.likes ?? {}, by: {} } }),
  state: () => ({ likes: { old: {}, by: {} }, shares: {} }),
  join: (a, b) => (lattice.maxMap(a.likes.old, b.likes.old), lattice.union(a.likes.by, b.likes.by), lattice.maxMap(a.shares, b.shares), a),
  read: { likes: (s) => lattice.sum(s.likes.old) + Object.keys(s.likes.by).length, shares: (s) => lattice.sum(s.shares) },
  merge: {
    like: (_s, a: { user?: string }) => ({ likes: { old: {}, by: { [a.user ?? "?"]: true } }, shares: {} }),
    share: (s, _a, c) => ({ likes: { old: {}, by: {} }, shares: { [c.replica]: (s.shares[c.replica] ?? 0) + 1 } }),
  },
});

describe("A4: rolling upgrades", () => {
  it("writes to a new field, acknowledged by an upgraded copy, survive an old leader, its checkpoints and a copy crash", () =>
    on(PostV1, { config: PIN }, async (w) => {
      await w.client.create({});
      const eu = await leader(w).spawnCopy("eu");
      const old = leader(w).name;
      for (let i = 0; i < 20; i++) await w.client.call("eu", "like", {});
      w.upgrade(eu, PostV2);
      await w.clock.sleep(1000);
      const c = w.router({ def: PostV2 });
      let acked = 0;
      for (let i = 0; i < 100; i++) if ((await c.call("eu", "share", {})).ok) acked++;
      for (let i = 0; i < 10; i++) expect((await c.call("eu", "like", {})).ok).toBe(true);
      expect(acked).toBe(100);
      await w.clock.sleep(3000);
      // The old leader has the likes, and says that it is missing something.
      expect(lattice.sum(leader(w).state.likes)).toBe(30);
      const mid = (await w.client.audit())!;
      expect(mid.consistent).toBe(false);
      expect(mid.problems.join()).toMatch(/shares/);
      leader(w).journal.checkpoint(); // what used to erase the last trace
      for (let i = 0; i < 5; i++) await c.call("us-east", "like", {});
      // One more write, so that the copy's disk knows the leader has all it could take.
      expect((await c.call("eu", "like", {})).ok).toBe(true);
      w.crash(eu, 100); // the copy alone holds the shares: they are on its disk
      await w.clock.sleep(3000);
      expect(values(await c.call("eu", "shares", {}))).toBe(100);
      w.upgrade(old, PostV2);
      await w.clock.sleep(3000);
      expect(values(await c.call("us-east", "shares", {}))).toBe(100);
      expect(values(await c.call("us-east", "likes", {}))).toBe(36);
      expect((await c.audit())!.consistent).toBe(true);
    }));

  it("an upgraded copy that must retire keeps what an old leader refuses, until it can deliver it", () =>
    on(PostV1, { config: { ...PIN, idleGossipMs: 200 } }, async (w) => {
      await w.client.create({});
      const eu = await leader(w).spawnCopy("eu");
      w.upgrade(eu, PostV2);
      await w.clock.sleep(500);
      const c = w.router({ def: PostV2 });
      for (let i = 0; i < 7; i++) expect((await c.call("eu", "share", {})).ok).toBe(true);
      leader(w).retireCopy(eu);
      await w.clock.sleep(5000);
      expect((w.nodes.get(eu) as any).drained).toBe(false);
      w.upgrade(leader(w).name, PostV2);
      await w.clock.sleep(3000);
      expect(values(await c.call("us-east", "shares", {}))).toBe(7);
      expect((w.nodes.get(eu) as any).drained).toBe(true);
    }));

  it("a new leader does not hand its state to old code, and old code does not start on newer state", () =>
    on(PostV2, { config: PIN }, async (w) => {
      await w.client.create({});
      await w.client.call("us-east", "share", {});
      const now = leader(w).name;
      w.def = PostV1; // the next node starts on old code
      await expect(w.client.moveLeader("eu")).rejects.toMatchObject({ code: "version", ran: "no" });
      expect((await w.client.call("asia", "like", {})).ok).toBe(true); // still serving
      w.upgrade(now, PostV1); // a rollback
      await w.clock.sleep(500);
      expect(await w.client.call("us-east", "like", {})).toMatchObject({ code: "version", ran: "no" });
      w.crash(now);
      (w as any).code.set(now, PostV2); // rolled forward again
      w.restart(now);
      await w.clock.sleep(500);
      expect(values(await w.client.call("us-east", "shares", {}))).toBe(1);
      expect(values(await w.client.call("us-east", "likes", {}))).toBe(1);
    }));

  it("a rollback right after an upgrade is refused too, although no checkpoint was due", () =>
    on(PostV1, { config: PIN }, async (w) => {
      await w.client.create({});
      await w.client.call("us-east", "like", {});
      const l = leader(w).name;
      w.upgrade(l, PostV2);
      await w.clock.sleep(500);
      expect((await w.router({ def: PostV2 }).call("us-east", "share", {})).ok).toBe(true);
      w.upgrade(l, PostV1);
      await w.clock.sleep(500);
      expect(await w.client.call("us-east", "like", {})).toMatchObject({ code: "version", ran: "no" });
    }));

  it("mixed versions in random order lose no acknowledged write, for a new field and for a changed one", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 12); seed++) {
      const next = seed % 2 ? PostV2 : PostV3;
      const w: SimWorld = new SimWorld(PostV1, {
        seed,
        latency: { scale: [0.3, 1, 2][seed % 3] },
        config: { retireAfterMs: 1500, leaderCooldownMs: 1500, gossipMs: [20, 50, 100][seed % 3] },
        fault: () => (w.rand() < 0.01 ? (w.rand() < 0.5 ? "request" : "reply") : null),
      });
      await w.run(async () => {
        while (!(await w.client.create({}).then(() => true, () => false)));
        const routers = [w.client, w.router({ def: next })];
        let likes = 0;
        let shares = 0;
        const tasks: Promise<void>[] = [];
        const end = w.clock.now() + 8000;
        const deploy = (async () => {
          await w.clock.sleep(2000);
          w.def = next; // nodes started from now on run the new code; the others follow one by one
          for (;;) {
            const old = [...w.nodes.entries()].filter(([, n]) => (n as any).deps.def === PostV1).map(([n]) => n);
            if (!old.length) break;
            w.upgrade(old[Math.floor(w.rand() * old.length)]!, next, w.rand() * 200);
            await w.clock.sleep(300 + w.rand() * 500);
          }
        })();
        const moves = (async () => {
          for (let k = 0; k < 3; k++) {
            await w.clock.sleep(1500 + w.rand() * 1000);
            await w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
          }
        })();
        for (let i = 0; w.clock.now() < end; i++) {
          const c = w.clock.now() > 2000 && w.rand() < 0.5 ? routers[1]! : routers[0]!;
          const op = c === routers[1] && w.rand() < 0.5 ? "share" : "like";
          const region = REGIONS[Math.floor(w.rand() * w.rand() * 5)]!;
          tasks.push(c.call(region, op, { user: `u${i}` }).then((o) => void (o.ok && (op === "like" ? likes++ : shares++))));
          await w.clock.sleep(8);
        }
        await Promise.all([...tasks, deploy, moves]);
        await w.clock.sleep(10_000);
        let a = await routers[1]!.audit().catch(() => null);
        for (let k = 0; !a && k < 10; k++) a = await routers[1]!.audit().catch(() => null);
        const l = leader(w);
        expect(a!.problems, `seed ${seed}`).toEqual([]);
        expect(next.read("shares", a!.state as any, {}, {} as any), `seed ${seed}: shares`).toBeGreaterThanOrEqual(shares);
        expect(next.read("likes", a!.state as any, {}, {} as any), `seed ${seed}: likes`).toBeGreaterThanOrEqual(likes);
        expect(shares, `seed ${seed}`).toBeGreaterThan(20);
        expect((l as any).deps.def, `seed ${seed}`).toBe(next);
      });
    }
  });

  it("an op the leader does not know yet did not run, and does not touch the directory", () =>
    on(PostV1, {}, async (w) => {
      await w.client.create({});
      let lookups = 0;
      const net = { call: (f: any, t: string, m: string, a: any) => (m === "topology" && lookups++, w.net.call(f, t, m, a)) } as any;
      const c = w.router({ def: PostV2, net });
      for (let i = 0; i < 50; i++) expect(await c.call("us-east", "share", {})).toMatchObject({ code: "unknown_op", ran: "no", retryable: false });
      expect(lookups).toBe(1);
    }));
});

describe("A5: audit tells the truth", () => {
  it("reports tokens that vanished, appeared twice or were never minted", () =>
    on(Orders, { config: PIN }, async (w) => {
      await w.client.create({ units: 100 });
      await leader(w).spawnCopy("eu");
      await w.client.call("eu", "order", { qty: 3 });
      const l = leader(w);
      const good = structuredClone(l.pool().ranges);
      expect(await w.client.audit()).toMatchObject({ consistent: true, problems: [] });
      l.pool().take(5);
      expect((await w.client.audit())!.problems.join()).toMatch(/100 tokens were minted and 95/);
      l.pool().ranges = [...structuredClone(good), ...structuredClone(copyIn(w, "eu").share().ranges)];
      expect((await w.client.audit())!.problems.join()).toMatch(/is in the pool and in .*copy\/eu/);
      l.pool().ranges = [...structuredClone(good), [200, 201]];
      expect(await w.client.audit()).toMatchObject({ consistent: false });
      l.pool().ranges = good;
      expect(await w.client.audit()).toMatchObject({ consistent: true });
    }));
});

describe("B6: identity and lifecycle", () => {
  it("many objects of one definition live side by side, whatever their ids", () =>
    on(TicketSale, {}, async (w) => {
      const ids = ["", "show-7", "a/b:c", "日本", "__proto__", "dir", " "];
      for (const [i, id] of ids.entries()) expect(await w.client.get(id).create({ tickets: i + 1 })).toMatchObject({ created: true });
      for (const [i, id] of ids.entries()) {
        const c = w.client.get(id);
        const got = await Promise.all(Array.from({ length: 10 }, () => c.call("eu", "buy", { userId: id })));
        expect(got.filter((o) => ticket(o) !== undefined).length, id).toBe(i + 1);
        expect((await c.audit())!.minted).toBe(i + 1);
      }
      expect(() => w.client.get("x".repeat(300))).toThrow(ElasticError);
      expect(() => w.client.get("\ud800")).toThrow(ElasticError);
      expect(await w.client.get("nobody").call("eu", "stock", {})).toMatchObject({ code: "not_found", ran: "no" });
    }));

  it("racing creators make one object and lose no sale; a later create erases nothing", () =>
    on(TicketSale, {}, async (w) => {
      const [a, b] = [w.router(), w.router()];
      const made = await Promise.all([a.create({ tickets: 100 }), b.create({ tickets: 100 }), a.create({ tickets: 5 })]);
      expect(made.filter((m) => m.created)).toHaveLength(1);
      for (let i = 0; i < 10; i++) await a.call("us-east", "buy", { userId: "a" });
      expect(await b.create({ tickets: 100 })).toMatchObject({ created: false, epoch: 1 });
      expect(await a.audit()).toMatchObject({ spent: 10, minted: 100, consistent: true });
    }));

  it("create is safe to repeat through lost messages and a directory crash", async () => {
    for (let at = 0; at <= 40; at += 4) {
      await on(TicketSale, { seed: at + 1 }, async (w) => {
        const first = w.client.create({ tickets: 9 }).catch(() => null);
        await w.clock.sleep(at);
        if (w.nodes.has("TicketSale/dir/us-east")) w.crash("TicketSale/dir/us-east", 50);
        await first;
        while (!(await w.client.create({ tickets: 9 }).then(() => true, () => false)));
        expect(await w.client.audit(), `at ${at}`).toMatchObject({ minted: 9, consistent: true });
      });
    }
  });

  it("destroy removes the object and its data, and a new one starts clean", () =>
    on(TicketSale, {}, async (w) => {
      const c = w.client.get("x");
      const stale = w.router().get("x");
      await c.create({ tickets: 50 });
      await leader(w).spawnCopy("eu");
      for (let i = 0; i < 30; i++) await c.call("eu", "buy", { userId: "secret-user" });
      await stale.call("eu", "stock", {});
      await c.moveLeader("asia"); // leaves a sealed leader behind
      expect(await c.destroy()).toEqual({ destroyed: true, silent: [] });
      expect(await c.destroy()).toEqual({ destroyed: false, silent: [] });
      for (const r of [c, stale]) expect(await r.call("eu", "buy", { userId: "z" })).toMatchObject({ code: "not_found", ran: "no" });
      await w.clock.sleep(3000);
      for (const [name, d] of (w as any).disks as Map<string, Map<string, unknown>>) {
        expect([...d.keys()], name).toEqual(["j/ckpt"]);
        expect(JSON.stringify(d.get("j/ckpt")).length, name).toBeLessThan(700);
      }
      const disks = JSON.stringify([...(w as any).disks].map(([n, d]) => [n, [...d]]));
      expect(disks).not.toContain("secret-user");
      const ticks = w.ticks;
      await w.clock.sleep(20_000);
      expect(w.ticks).toBe(ticks);
      expect(await c.create({ tickets: 2 })).toMatchObject({ created: true, epoch: 3 });
      expect(await c.audit()).toMatchObject({ minted: 2, spent: 0, consistent: true });
    }));
});

describe("B7: idempotency keys", () => {
  const buyers = (s: unknown) => sales(s).map(([, u]) => u);

  it("a client that retries after a lost reply gets its one ticket, join and mint back", async () => {
    for (const first of [true, false]) for (const region of ["eu", "us-east"]) {
      let lose = 0;
      await on(TicketSale, { config: PIN, fault: (m) => (m.method === "op" && lose-- > 0 ? "reply" : null) }, async (w) => {
        await w.client.create({ tickets: 10 });
        await leader(w).spawnCopy("eu");
        await w.client.topology(true);
        const label = `${region} first=${first}`;
        for (const [op, args] of [["buy", { userId: "ann" }], ["join", {}], ["addTickets", { n: 5 }]] as const) {
          lose = 9; // more than the router repeats by itself
          const lost = await w.client.call(region, op, args, { key: `k-${op}`, first });
          expect(lost, label).toMatchObject({ ok: false, ran: "unknown", retryable: true });
          lose = 0;
          const again = await w.client.call(region, op, args, { key: `k-${op}` });
          expect(again, label).toMatchObject({ ok: true, replayed: true });
          expect(await w.client.call("asia", op, args, { key: `k-${op}` }), label).toEqual(again);
        }
        await w.clock.sleep(500);
        const a = (await w.client.audit())!;
        expect(buyers(a.state), label).toEqual(["ann"]);
        expect(joined(a.state), label).toBe(1);
        expect(a.minted, label).toBe(15);
      });
    }
  });

  it("a retry does not guess: if a copy that may have run it is silent, the answer is unknown", () =>
    on(TicketSale, { config: { ...PIN, gossipMs: 5000 } }, async (w) => {
      await w.client.create({ tickets: 10 });
      const eu = await leader(w).spawnCopy("eu");
      await w.client.topology(true);
      expect(ticket(await w.client.call("eu", "buy", { userId: "ann" }, { key: "k", first: true }))).toBeDefined();
      w.crash(eu); // with the only record of the sale on its disk
      expect(await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" })).toMatchObject({ ran: "unknown", retryable: true });
      w.restart(eu);
      await w.clock.sleep(1000);
      expect(await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" })).toMatchObject({ ok: true, replayed: true });
      expect(await w.client.audit()).toMatchObject({ spent: 1, consistent: true });
    }));

  it("a copy that restarted and then retired still told the leader which keys it ran", () =>
    on(TicketSale, { config: { ...PIN, gossipMs: 5000 } }, async (w) => {
      await w.client.create({ tickets: 10 });
      const eu = await leader(w).spawnCopy("eu");
      await w.client.topology(true);
      expect((await w.client.call("eu", "join", {}, { key: "k", first: true })).ok).toBe(true);
      w.crash(eu, 0);
      await w.clock.sleep(100);
      leader(w).retireCopy(eu);
      await w.clock.sleep(8000);
      expect((w.nodes.get(eu) as any).drained).toBe(true);
      expect(await w.client.call("eu", "join", {}, { key: "k" })).toMatchObject({ ok: true, replayed: true });
      expect(joined((await w.client.audit())!.state)).toBe(1);
    }));

  it("a first attempt that arrives after its retry does not run again", () =>
    on(TicketSale, { config: PIN, latency: { scale: 1 } }, async (w) => {
      await w.client.create({ tickets: 10 });
      const eu = await leader(w).spawnCopy("eu");
      const retry = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" });
      w.crash(eu, 0); // its promise not to run the key is durable
      await w.clock.sleep(500);
      const late = await w.net.call("eu", eu, "op", { op: "buy", args: { userId: "ann" }, origin: "eu", key: "k", first: true });
      expect(ticket(late)).toBe(ticket(retry));
      expect((await w.client.audit())!.spent).toBe(1);
    }));

  it("concurrent calls with one key run once; a key belongs to one op; a failed call frees it", () =>
    on(Orders, { config: PIN }, async (w) => {
      await w.client.create({ units: 100 });
      for (const r of ["eu", "asia"]) await leader(w).spawnCopy(r);
      const outs = await Promise.all(REGIONS.map((r) => w.client.call(r, "order", { qty: 2 }, { key: "k" })));
      expect(new Set(outs.map((o) => JSON.stringify(values(o)))).size).toBe(1);
      expect(await w.client.call("eu", "mint", { n: 1 }, { key: "k" })).toMatchObject({ code: "bad_argument", ran: "no" });
      expect(await w.client.call("eu", "order", { qty: 2, explode: true }, { key: "x" })).toMatchObject({ ran: "no" });
      expect(await w.client.call("eu", "order", { qty: 2 }, { key: "x" })).toMatchObject({ ok: true });
      expect((await w.client.call("eu", "order", { qty: 1 }, { key: "" })).ok).toBe(false);
      expect(await w.client.audit()).toMatchObject({ spent: 4, consistent: true });
    }));

  it("keys are forgotten after ttlMs, or when there are more than max", () =>
    on(Register, { config: { ...PIN, opTimeoutMs: 1000, keys: { ttlMs: 5000, max: 3 } } }, async (w) => {
      await w.client.create({});
      const incr = async (key: string) => values(await w.client.call("us-east", "incr", {}, { key })).result;
      expect([await incr("a"), await incr("a")]).toEqual([1, 1]);
      await w.clock.sleep(5001);
      expect(await incr("a")).toBe(2);
      for (const k of ["b", "c", "d"]) (await w.clock.sleep(1000), await incr(k));
      expect(await incr("a")).toBe(6); // pushed out by three newer ones
      expect((await w.client.stats()).leader.keys.evicted).toBeGreaterThan(0);
    }));

  it("every op runs exactly once under loss, crashes, leader moves and eager client retries", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 12); seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(TicketSale, {
        seed,
        latency: { scale: [0.3, 1, 2][seed % 3] },
        config: { gossipMs: [20, 50, 100][seed % 3], retireAfterMs: 1500, leaderCooldownMs: 1500, escrow: { minChunk: 1 + (seed % 5) } },
        fault: () => (calm || w.rand() >= 0.05 ? null : w.rand() < 0.5 ? "request" : "reply"),
      });
      await w.run(async () => {
        while (!(await w.client.create({ tickets: 5000 }).then(() => true, () => false)));
        const stop = w.clock.now() + 5000;
        const got = new Map<string, unknown>();
        let joins = 0, minted = 0, changed = 0;
        const user = async (u: number) => {
          for (let k = 0; w.clock.now() < stop; k++) {
            const op = (["buy", "join", "buy", "addTickets"] as const)[k % 4]!;
            const key = `${u}-${k}`;
            const args = op === "addTickets" ? { n: 3 } : { userId: key };
            let first = w.rand() < 0.7;
            for (let answers = 0; answers < 2; ) {
              const o = await w.client.call(REGIONS[Math.floor(w.rand() * 5)]!, op, args, { key, first, timeoutMs: w.rand() < 0.1 ? 100 : 3000 });
              first = false;
              if (!o.ok) {
                await w.clock.sleep(50);
                continue;
              }
              // Ask once more even after success: the answer must not change.
              if (answers++ === 0) got.set(key, o.value);
              else if (JSON.stringify(got.get(key)) !== JSON.stringify(o.value)) changed++;
              if (w.rand() < 0.7) break;
            }
            if (op === "join") joins++;
            if (op === "addTickets") minted += 3;
          }
        };
        const chaos = (async () => {
          while (w.clock.now() < stop) {
            await w.clock.sleep(300 + w.rand() * 500);
            const names = [...w.nodes.keys()];
            w.crash(names[Math.floor(w.rand() * names.length)]!, w.rand() * 300);
            if (w.rand() < 0.3) void w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
          }
          calm = true;
        })();
        await Promise.all([chaos, ...Array.from({ length: 25 }, (_, u) => user(u))]);
        await w.clock.sleep(8000);
        const a = (await w.client.audit())!;
        const s = a.state;
        const sold = [...got].filter(([, v]) => (v as any)?.ticketId !== undefined);
        expect(changed, `seed ${seed}: answers that changed`).toBe(0);
        expect(buyers(s).sort(), `seed ${seed}: one ticket per buyer`).toEqual(sold.map(([k]) => k).sort());
        expect(joined(s), `seed ${seed}: joins`).toBe(joins);
        expect(a.minted, `seed ${seed}: mints`).toBe(5000 + minted);
        expect(a, `seed ${seed}: ${a.problems}`).toMatchObject({ consistent: true });
        expect(sold.length).toBeGreaterThan(50);
      });
    }
  });
});

describe("B8: failures and deadlines", () => {
  /** Calls to `region` hang for ever. */
  const hang = (w: SimWorld, hit: (to: string, method: string, from: string) => boolean) => {
    const inner = w.net.call;
    (w.net as any).call = (f: any, t: string, m: string, a: any) => (hit(t, m, f) ? new Promise(() => {}) : inner.call(w.net, f, t, m, a));
  };

  it("says for every kind of failure whether the op ran", async () => {
    await on(TicketSale, { config: PIN }, async (w) => {
      expect(await w.client.call("eu", "buy", {})).toMatchObject({ code: "not_found", ran: "no" });
      await w.client.create({ tickets: 5 });
      expect(await w.client.call("eu", "nope", {})).toMatchObject({ code: "unknown_op", ran: "no" });
      expect(await w.client.call("mars", "buy", {})).toMatchObject({ code: "bad_argument", ran: "no" });
      const l = leader(w).name;
      w.crash(l);
      expect(await w.client.call("eu", "buy", { userId: "a" })).toMatchObject({ ran: "unknown", retryable: false });
      expect(await w.client.call("eu", "stock", {})).toMatchObject({ code: "unreachable", retryable: true });
      expect((await w.client.sequence("eu", [{ op: "addTickets", args: { n: 1 } }, { op: "addTickets", args: { n: 1 } }]))[1]).toMatchObject({ ran: "unknown" });
      await expect(w.client.moveLeader("asia")).rejects.toBeInstanceOf(ElasticError);
    });
    await on(TicketSale, { config: { ...PIN, maxQueueMs: 5 } }, async (w) => {
      await w.client.create({ tickets: 500 });
      const outs = await Promise.all(Array.from({ length: 50 }, () => w.client.call("eu", "buy", { userId: "x" })));
      expect(outs.find((o) => !o.ok)).toMatchObject({ code: "overloaded", ran: "no", retryable: true });
    });
  });

  it("a call into a node that hangs ends at its deadline, as unknown", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 5 });
      hang(w, (_t, m) => m === "op");
      const t0 = w.clock.now();
      expect(await w.client.call("eu", "buy", { userId: "a" }, { timeoutMs: 700 })).toMatchObject({ code: "timeout", ran: "unknown" });
      expect(w.clock.now() - t0).toBe(700);
    }));

  it("a region that hangs holds up neither spawns nor leader moves elsewhere", () =>
    on(TicketSale, {}, async (w) => {
      hang(w, (t) => t.includes("/copy/asia/"));
      await w.client.create({ tickets: 100_000 });
      const load = async (r: string, ms: number) => {
        for (let i = 0; i < ms / 40; i++) (void w.client.call(r, "stock", {}), await w.clock.sleep(40));
      };
      await Promise.all([load("asia", 6000), w.clock.sleep(1000).then(() => load("eu", 5000))]);
      expect(copyIn(w, "eu")).toBeDefined();
      const t0 = w.clock.now();
      await w.client.moveLeader("eu");
      expect(w.clock.now() - t0).toBeLessThan(1000);
      expect((await w.client.call("asia", "stock", {})).ok).toBe(true);
    }));

  it("B4: buyers do not wait for a holder that hangs, and are not told a false sold out", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 40 });
      for (const r of ["eu", "asia"]) await leader(w).spawnCopy(r);
      await w.clock.sleep(1000);
      const stranded = copyIn(w, "asia").share().count;
      expect(stranded).toBeGreaterThan(0);
      hang(w, (t, _m, from) => t.includes("/copy/asia/") || from === "asia");
      const waits: number[] = [];
      let sold = 0, soldOut = 0;
      const refused: Outcome[] = [];
      for (let i = 0; i < 100; i++) {
        const t0 = w.clock.now();
        const o = await w.client.call(i % 2 ? "eu" : "us-east", "buy", { userId: `${i}` });
        waits.push(w.clock.now() - t0);
        if (ticket(o) !== undefined) sold++;
        else if (o.ok) soldOut++;
        else refused.push(o);
      }
      expect(sold).toBe(40 - stranded);
      expect(soldOut).toBe(0);
      expect(refused[0]).toMatchObject({ code: "unreachable", ran: "no" });
      expect(Math.max(...waits)).toBeLessThan(2500);
      expect(waits.filter((x) => x > 900).length).toBeLessThan(5); // then nobody waits for it
    }));

  it("an op that waits out a stuck handoff did not run, and says so", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 5 });
      hang(w, (_t, m) => m === "activate");
      void w.client.moveLeader("eu").catch(() => {});
      await w.clock.sleep(400);
      expect(await w.client.call("us-east", "addTickets", { n: 1 })).toMatchObject({ code: "unreachable", ran: "no", retryable: true });
      expect((await w.client.stats()).leader.minted).toBe(5);
    }));
});

describe("C9: idle objects sleep", () => {
  it("a cold object runs no timer and writes nothing", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 10 });
      await w.client.call("us-east", "buy", { userId: "a" });
      await w.clock.sleep(5000);
      const before = { ticks: w.ticks, rows: w.storage.rows, messages: w.messages };
      await w.clock.sleep(600_000);
      expect({ ticks: w.ticks, rows: w.storage.rows, messages: w.messages }).toEqual(before);
      expect((await w.client.stats()).leader).toMatchObject({ asleep: true });
      expect(ticket(await w.client.call("eu", "buy", { userId: "b" }))).toBeDefined();
    }), 60_000);

  it("a hot object goes back to sleep once its copies have retired, and wakes for more load", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 100_000 });
      const burst = async () => {
        for (let i = 0; i < 300; i++) (void w.client.call(REGIONS[i % 5]!, i % 2 ? "buy" : "stock", { userId: "x" }), await w.clock.sleep(10));
      };
      for (let round = 0; round < 2; round++) {
        await burst();
        expect((await w.client.topology(true))!.copies.length).toBeGreaterThan(3);
        await w.clock.sleep(20_000);
        const before = { ticks: w.ticks, rows: w.storage.rows, messages: w.messages };
        await w.clock.sleep(600_000);
        expect({ ticks: w.ticks, rows: w.storage.rows, messages: w.messages }).toEqual(before);
        // Retired copies are done for good: one small row each.
        for (const [name, d] of (w as any).disks as Map<string, Map<string, unknown>>) if (name.includes("/copy/")) expect([...d.keys()], name).toEqual(["j/ckpt"]);
      }
      expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 300 });
    }), 60_000);

  it("waking an evicted cold leader writes nothing for a read", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 10 });
      await w.clock.sleep(5000);
      const l = leader(w).name;
      w.crash(l, 0); // as an eviction
      await w.clock.sleep(5000);
      const rows = w.storage.rows;
      w.crash(l, 0);
      expect((await w.client.call("us-east", "stock", {})).ok).toBe(true);
      await w.clock.sleep(5000);
      expect(w.storage.rows - rows).toBe(0);
    }));
});

describe("C10: the directory is not on the data path", () => {
  it("many slow routers ask it once each, and still learn of new copies and leaders", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      let lookups = 0;
      const net = { call: (f: any, t: string, m: string, a: any) => (m === "topology" && lookups++, w.net.call(f, t, m, a)) } as any;
      await w.client.create({ tickets: 100 });
      const routers = Array.from({ length: 50 }, () => w.router({ net }));
      const served = async () => new Set(await Promise.all(routers.map(async (c) => ((await c.call("eu", "stock", {})) as any).served)));
      const round = async (n: number) => {
        for (let i = 0; i < n; i++) (await served(), await w.clock.sleep(1000));
      };
      await round(10);
      const eu = await leader(w).spawnCopy("eu");
      await round(2);
      expect(await served()).toEqual(new Set([eu]));
      await w.client.moveLeader("asia");
      await round(3);
      for (const c of routers) expect((await c.topology())!.leader.region).toBe("asia");
      expect(lookups).toBe(50);
    }));

  it("a stale topology is refreshed behind the op's back", () =>
    on(TicketSale, { config: { ...PIN, topologyTtlMs: 100 } }, async (w) => {
      const net = { call: async (f: any, t: string, m: string, a: any) => (m === "topology" && (await w.clock.sleep(500)), w.net.call(f, t, m, a)) } as any;
      await w.client.create({ tickets: 1 });
      const c = w.router({ net });
      await c.call("us-east", "stock", {});
      await w.clock.sleep(1000);
      const t0 = w.clock.now();
      await c.call("us-east", "stock", {});
      expect(w.clock.now() - t0).toBeLessThan(20);
    }));

  it("P10: the directory refuses an older leader of the same epoch, whatever version it claims", () =>
    on(TicketSale, {}, async (w) => {
      await w.client.create({ tickets: 1 });
      const old = (await w.client.topology(true))!;
      await w.client.moveLeader("eu");
      await w.clock.sleep(500);
      const r = await w.net.call("us-east", "TicketSale/dir/us-east", "setTopology", { ...old, version: 999 } satisfies Topology);
      expect(r.ok).toBe(false);
      expect((await w.client.topology(true))!.leader.region).toBe("eu");
    }));
});

describe("new copies", () => {
  it("start with a share that matches what their region has been buying", () =>
    on(TicketSale, { config: PIN }, async (w) => {
      await w.client.create({ tickets: 100_000 });
      for (let i = 0; i < 200; i++) (void w.client.call("eu", "buy", { userId: "x" }), await w.clock.sleep(10)); // 100/s
      await leader(w).spawnCopy("eu");
      await w.clock.sleep(100);
      expect(copyIn(w, "eu").share().count).toBeGreaterThan(50);
    }));
});

describe("C11: staleness", () => {
  it("a read is never older than it says, at any clock error, wherever the write was made", async () => {
    const Marks = defineCore<{ at: Record<string, number> }>({
      name: "Marks",
      state: () => ({ at: {} }),
      join: (a, b) => (lattice.maxMap(a.at, b.at), a),
      read: { all: (s) => ({ ...s.at }) },
      merge: { mark: (_s, a: { t: number }, ctx) => ({ at: { [ctx.replica]: a.t } }) },
    });
    for (let seed = 1; seed <= 6; seed++) {
      // Every node's clock is wrong by up to 5 s.
      const clockErrorMs = (n: string) => ((n.length * 7919 + n.charCodeAt(n.length - 3) * 104_729 * seed) % 10_000) - 5000;
      await on(Marks, { seed, clockErrorMs, config: { ...PIN, gossipMs: [50, 300, 900][seed % 3], idleGossipMs: 1000 } }, async (w) => {
        await w.client.create({});
        for (const r of ["eu", "asia", "sa"]) await leader(w).spawnCopy(r);
        const acked: { by: string; t: number; at: number }[] = [];
        let checked = 0, tight = 0;
        const stop = w.clock.now() + 20_000;
        const writer = async (r: string) => {
          while (w.clock.now() < stop) {
            const t = w.clock.now();
            const o = await w.client.call(r, "mark", { t });
            if (o.ok) acked.push({ by: o.served, t, at: w.clock.now() });
            await w.clock.sleep(w.rand() * 1500);
          }
        };
        const reader = async (r: string) => {
          while (w.clock.now() < stop) {
            const known = acked.slice();
            const t0 = w.clock.now();
            const o = await w.client.call(r, "all", {});
            if (!o.ok) continue;
            const s = o.value as Record<string, number>;
            for (const a of known) {
              if (t0 - a.at > o.stalenessMs! && (s[a.by] ?? 0) < a.t) throw new Error(`seed ${seed}: missed a write ${t0 - a.at} ms old, bound ${o.stalenessMs}`);
            }
            checked++;
            if (o.stalenessMs! < 5000) tight++;
            await w.clock.sleep(20 + w.rand() * 100);
          }
        };
        await Promise.all([writer("asia"), writer("sa"), writer("us-east"), reader("eu"), reader("us-east"), reader("asia")]);
        expect(checked).toBeGreaterThan(100);
        expect(tight / checked).toBeGreaterThan(0.95); // honest, and not by saying "unknown"
      });
    }
  });
});

describe("C12: messages from outside", () => {
  it("a forged retire, borrow, init or op is refused; the object works for those who hold the secret", () =>
    on(TicketSale, { secret: "s3cret", config: PIN }, async (w) => {
      await w.client.create({ tickets: 100 });
      const eu = await leader(w).spawnCopy("eu");
      const l = leader(w).name;
      const dir = "TicketSale/dir/us-east";
      const forge = { from: eu, region: "eu", seq: 99, want: 1e9 };
      for (const $ of [undefined, {}, { a: "guess!" }, { a: "s3cret0" }, { a: 7 }, null]) {
        const wrap = (x: object) => ($ === undefined ? x : { ...x, $ });
        for (const [to, m, x] of [[l, "retire", {}], [l, "borrow", forge], [eu, "release", { fraction: 1 }], [eu, "retire", {}], [dir, "reset", { params: { tickets: 1 } }], [dir, "destroy", {}], [dir, "setTopology", { epoch: 9 }], [l, "moveTo", { region: "eu" }]] as const) {
          await expect(w.net.call("eu", to, m, wrap(x)), `${m} ${JSON.stringify($)}`).rejects.toThrow(/unauthorized/);
        }
        expect(await w.net.call("eu", l, "op", wrap({ op: "buy", args: {}, origin: "eu" }))).toMatchObject({ code: "unauthorized", ran: "no" });
      }
      expect(await w.router({ secret: "wrong" }).call("eu", "buy", { userId: "x" })).toMatchObject({ ok: false, ran: "no" });
      expect((await w.client.call("eu", "buy", { userId: "x" })).ok).toBe(true);
      await w.client.moveLeader("asia");
      expect((await w.client.call("eu", "addTickets", { n: 1 })).ok).toBe(true);
      expect(await w.client.audit()).toMatchObject({ consistent: true, spent: 1, minted: 101 });
    }));

  it("a secret can be rotated: old and new are accepted while both are listed", () =>
    on(TicketSale, { secret: ["new", "old"] }, async (w) => {
      await w.client.create({ tickets: 1 });
      expect((await w.router({ secret: "old" }).call("eu", "stock", {})).ok).toBe(true);
    }));
});
