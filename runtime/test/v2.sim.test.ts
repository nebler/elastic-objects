/**
 * The typed API: fields, handles, generated joins, quantities, versions, and
 * the test kit. Compile-time mistakes are in types.ts.
 */
import { describe, expect, it } from "vitest";
import { TicketSale, auditSale } from "../examples/ticket-sale.js";
import { Copy } from "../src/core/copy.js";
import { settled } from "../src/core/elastic.js";
import { Leader } from "../src/core/leader.js";
import { names } from "../src/core/node.js";
import { SimWorld } from "../src/core/sim.js";
import { typedClient } from "../src/core/typed.js";
import { type Elastic, ElasticError, counter, defineElastic, each, log, max, quantity, register, set, table } from "../src/index.js";
import { explore, simulate } from "../src/testing.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const SEEDS = Number(process.env.SEEDS ?? 8);

/** Every kind of field, and a method for every operation. */
const Kinds = defineElastic({
  name: "Kinds",
  state: { stock: quantity(), cents: quantity({ typicalTake: 10 }), n: counter(), hi: max(), tags: set<string | number>(), notes: log<{ text: string }>(), owner: register<{ name: string }>({ name: "nobody" }), rows: table<{ v: number }>(), votes: each(each(set<string>())), totals: each(counter()) },
  create(s, p: { stock: number; cents: number }) {
    s.stock.put(p.stock);
    s.cents.put(p.cents);
    s.rows.set("first", { v: 1 });
  },
  methods: ({ read, merge, exclusive }) => ({
    look: read((s) => ({
      stock: s.stock.peek(), cents: s.cents.peek(), n: s.n.peek(), hi: s.hi.peek(), tags: [...s.tags.peek()].sort(), notes: s.notes.peek().map((x) => x.text).sort(),
      owner: s.owner.peek().name, rows: [...s.rows.peekEntries()].map(([k, r]) => `${k}=${r.v}`).sort(),
      votes: [...s.votes.peekEntries()].flatMap(([a, m]) => [...m.peekEntries()].map(([b, v]) => `${a}/${b}:${v.peekSize()}`)).sort(),
      totals: [...s.totals.peekEntries()].map(([k, t]) => `${k}=${t.peek()}`).sort(),
    })),
    write: merge((s, a: { by: number; text: string }) => {
      s.n.add(a.by);
      s.n.add(1);
      s.hi.raise(a.by);
      s.tags.add(a.text);
      s.tags.add(a.by);
      s.notes.append({ text: a.text });
      s.votes.at(a.text).at("x").add(a.text);
      s.totals.at(a.text).add(a.by);
      return { n: s.n.peek(), has: s.tags.peekHas(a.text), size: s.tags.peekSize(), notes: s.notes.peekSize(), mine: s.totals.at(a.text).peek() };
    }),
    order: merge((s, a: { units: number; cents: number; fail?: boolean }) => {
      const units = s.stock.take(a.units);
      const cents = s.cents.take(a.cents);
      if (a.fail) throw new Error("changed my mind");
      if (!units || !cents) {
        // Whatever was taken and is not needed goes back, in the same step.
        if (units) s.stock.put(units.count);
        if (cents) s.cents.put(cents.count);
        return { ok: false } as const;
      }
      s.notes.append({ text: "order" });
      return { ok: true, units: [...units.serials()], first: cents.first, count: cents.count } as const;
    }),
    refund: merge((s, a: { units: number }) => s.stock.put(a.units)),
    own: exclusive((s, a: { name: string }) => {
      const before = s.owner.value().name;
      s.owner.set(a);
      s.rows.set(a.name, { v: s.rows.entries()[Symbol.iterator]().next().value![1].v + 1 });
      return { before, after: s.owner.value().name, rows: [...s.rows.entries()].length };
    }),
    drop: exclusive({ key: "row" }, (s, a: { row: string }) => (s.rows.delete(a.row), s.rows.get(a.row) ?? null)),
    count: exclusive({ sees: "acknowledged" }, (s) => ({ n: s.n.value(), stock: s.stock.value() })),
    cast: exclusive((s, a: { what: string }): any => {
      const any = s as any;
      return { value: () => any.n.value(), assign: () => (any.n = 1), mutate: () => (any.owner.value().name = "x"), text: () => any.n.add("1"), key: () => any.totals.at(3) }[a.what]!();
    }),
    castMerge: merge((s, a: { what: string }): any => ({ set: () => (s as any).owner.set({ name: "x" }), swallow: () => { let got; try { got = s.stock.take(10); } catch { /* must not hide it */ } return got?.count ?? "hidden"; } })[a.what]!()),
    leak: merge((s) => ((globalThis as any).leaked = s.n, null)),
  }),
});

const pinned = async <T>(def: Elastic, seed: number, f: (w: SimWorld) => Promise<T>) => {
  const w = new SimWorld(def.core, { seed, config: PIN });
  return w.run(() => f(w), 1e9);
};
const leader = (w: SimWorld) => [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;

describe("fields", () => {
  it("a method reads its own writes, and every copy ends up with all of them", async () => {
    const w = simulate(Kinds);
    await w.create("k", { stock: 100, cents: 1000 });
    expect(await w.get("k", { region: "eu" }).write({ by: 5, text: "a" })).toEqual({ n: 6, has: true, size: 2, notes: 1, mine: 5 });
    await Promise.all(REGIONS.map((region, i) => w.get("k", { region }).write({ by: -i, text: "constructor" })));
    await w.get("k", { region: "sa" }).refund({ units: 7 });
    expect(await w.get("k", { region: "asia" }).own({ name: "ann" })).toEqual({ before: "nobody", after: "ann", rows: 2 });
    await w.settle();
    const seen = await Promise.all(REGIONS.map((region) => w.get("k", { region }).look()));
    for (const s of seen) expect(s).toEqual(seen[0]);
    expect(seen[0]).toEqual({
      stock: 107, cents: 1000, n: 5 + 1 - 10 + 5, hi: 5, tags: [-1, -2, -3, -4, 0, 5, "a", "constructor"], notes: ["a", ...Array(5).fill("constructor")],
      owner: "ann", rows: ["ann=2", "first=1"], votes: ["a/x:1", "constructor/x:1"], totals: ["a=5", "constructor=-10"],
    });
    expect(await w.get("k", { region: "eu" }).drop({ row: "first" })).toBeNull();
    await w.settle();
    expect((await w.get("k", { region: "sa" }).look()).rows).toEqual(["ann=2"]);
    expect([...(await w.exact("k")).rows.entries()]).toEqual([["ann", { v: 2 }]]);
  });

  it("generated joins are commutative, associative and idempotent, and share nothing that changes", async () => {
    const states: any[] = [Kinds.core.state()];
    for (let seed = 1; seed <= 3; seed++) {
      await pinned(Kinds, seed, async (w) => {
        await w.client.create({ stock: 50, cents: 500 });
        for (const r of ["eu", "asia"]) await leader(w).spawnCopy(r);
        await w.client.topology(true);
        for (let i = 0; i < 30; i++) {
          const op = ["write", "order", "refund", "own", "drop"][Math.floor(w.rand() * 5)]!;
          const t = ["a", "b", "__proto__"][Math.floor(w.rand() * 3)]!;
          await w.client.call(["eu", "asia", "us-east"][i % 3]!, op, { by: i % 4, text: t, units: 1, cents: 3, name: t, row: t });
          for (const n of w.nodes.values()) if (n instanceof Copy || n instanceof Leader) states.push(structuredClone(n.state));
        }
      });
    }
    const { join } = Kinds.core;
    const j = (a: any, b: any) => join(structuredClone(a), structuredClone(b));
    const rand = new SimWorld(Kinds.core, { seed: 5 }).rand;
    // States of different objects never meet, so take all three from one run.
    const pick = (run: number) => states[1 + run * 90 + Math.floor(rand() * 90)] ?? states[0];
    for (let i = 0; i < 300; i++) {
      const [a, b, c] = [pick(i % 3), pick(i % 3), pick(i % 3)];
      expect(j(a, b)).toEqual(j(b, a));
      expect(j(j(a, b), c)).toEqual(j(a, j(b, c)));
      expect(j(j(a, b), b)).toEqual(j(a, b));
      const from = structuredClone(b);
      join(join(structuredClone(a), from), structuredClone(c));
      expect(from).toEqual(b);
    }
  });

  it("what the types forbid also fails at run time, and changes nothing", async () => {
    const w = simulate(Kinds);
    await w.create("k", { stock: 10, cents: 10 });
    const k = w.get("k", { region: "eu" });
    for (const [what, why] of [["value", /is exact/], ["assign", /is a field/], ["mutate", /read-only/]] as const) await expect(k.cast({ what }), what).rejects.toMatchObject({ code: "threw", ran: "no", message: expect.stringMatching(why) });
    for (const what of ["text", "key"]) await expect(k.cast({ what }), what).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    await expect(k.castMerge({ what: "set" })).rejects.toMatchObject({ code: "threw", message: expect.stringMatching(/only in an exclusive/) });
    await expect(k.drop({ row: 5 as any })).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    await k.leak();
    expect(() => (globalThis as any).leaked.add(1)).toThrow(/after the method returned/);
    expect(await k.look()).toMatchObject({ n: 0, owner: "nobody" });
  });

  it("a definition with a mistake is refused when it is made", () => {
    const make = (over: object) => () => defineElastic({ name: "X", state: { a: counter() }, create() {}, methods: () => ({}), ...over } as any);
    expect(make({ state: { then: 1 } })).toThrow(/cannot be used/);
    expect(make({ state: { a: 1 } })).toThrow(/not a field/);
    expect(make({ methods: () => ({ constructor: 1 }) })).toThrow(/cannot be used/);
    expect(make({ methods: () => ({ go: () => 1 }) })).toThrow(/must be made with/);
    expect(make({ methods: (is: any) => ({ go: is.exclusive({ sees: "everything" }, () => 1) }) })).toThrow(/not supported/);
    expect(make({ renamed: { a: "b" } })).toThrow(/raise version/);
    expect(make({ version: 2, state: { q: quantity() }, renamed: { q: "b" } })).toThrow(/quantity/);
    expect(() => each(quantity() as any)).toThrow(/can be nested/);
    expect(() => quantity({ typicalTake: 0 })).toThrow();
  });
});

describe("quantities", () => {
  it("two quantities in one method move together or not at all, each with its own serials", async () => {
    const w = simulate(Kinds);
    await w.create("k", { stock: 10, cents: 35 });
    const order = (region: string, units: number, cents: number, fail?: boolean) => w.get("k", { region }).order({ units, cents, fail });
    await expect(order("eu", 1, 10, true)).rejects.toMatchObject({ code: "threw", ran: "no" });
    const got = await Promise.all(REGIONS.map((r) => order(r, 1, 10)));
    const won = got.filter((g) => g.ok);
    expect(won).toHaveLength(3); // 35 cents buy three times 10
    expect(new Set(won.flatMap((g) => g.units)).size).toBe(3);
    expect(await order("sa", 7, 5)).toMatchObject({ ok: true, count: 5 }); // the last of both, collected from every copy
    expect(await order("eu", 1, 1)).toEqual({ ok: false });
    const a = (await w.admin("k").audit())!;
    expect(a.problems).toEqual([]);
    expect(a.quantities.stock).toMatchObject({ minted: 12, spent: 12 }); // the two who lacked cents took one and put one back
    expect(a.quantities.cents).toMatchObject({ minted: 35, spent: 35 });
    expect([a.state.stock.value(), a.state.cents.value()]).toEqual([0, 0]);
  });

  it("units put on a copy can be taken there at once, and elsewhere after the next gossip", async () => {
    const w = simulate(Kinds);
    await w.create("k", { stock: 0, cents: 100 });
    const [eu, asia] = [w.get("k", { region: "eu" }), w.get("k", { region: "asia" })];
    const all = { units: 5, cents: 1 };
    expect(await eu.order(all)).toEqual({ ok: false });
    await eu.refund({ units: 5 });
    expect(await eu.order(all)).toMatchObject({ ok: true, units: [0, 1, 2, 3, 4] });
    await eu.refund({ units: 5 });
    await w.settle();
    await w.sleep(200); // longer than a copy remembers "sold out"
    expect(await asia.order(all)).toMatchObject({ ok: true, units: [5, 6, 7, 8, 9] }); // never the same serials again
    const a = (await w.admin("k").audit())!;
    expect(a.quantities.stock).toMatchObject({ minted: 10, spent: 10, unissued: 0 });
    expect(a.consistent).toBe(true);
  });

  it("a bad amount fails the call with ran: no, and a method cannot hide that it is waiting for units", async () => {
    const w = simulate(Kinds);
    await w.create("k", { stock: 10, cents: 10 });
    const k = w.get("k", { region: "eu" });
    for (const n of [0, -1, NaN, 1.5, Infinity, "2" as any, undefined as any, 1_000_001]) await expect(k.order({ units: n, cents: 1 }), String(n)).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    for (const n of [-1, NaN, 0.5, 1e13]) await expect(k.refund({ units: n }), String(n)).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    await k.refund({ units: 0 });
    await expect(w.create("bad", { stock: -1, cents: 0 })).rejects.toMatchObject({ code: "bad_argument", ran: "no" });
    expect((await w.exact("k")).stock.value()).toBe(10);
    expect(await k.castMerge({ what: "swallow" })).toBe(10); // collected from every copy, although the method caught the signal
  });

  it("many takes and puts of two quantities under loss, crashes and leader moves: books balance and no serial repeats", async () => {
    let refused = 0, sold = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(Kinds.core, {
        seed,
        latency: { scale: [0.3, 1, 2][seed % 3] },
        config: { gossipMs: [20, 50, 100][seed % 3], retireAfterMs: 1500, leaderCooldownMs: 1500, spawnOpsPerSec: 5, escrow: { minChunk: 1 + (seed % 5) } },
        fault: () => (calm || w.rand() >= 0.03 ? null : w.rand() < 0.5 ? "request" : "reply"),
      });
      await w.run(async () => {
        while (!(await w.client.create({ stock: 300, cents: 3000 }).then(() => true, () => false)));
        const stop = w.clock.now() + 6000;
        const units = new Set<number>();
        let twice = 0, refunds = 0;
        const user = async (u: number) => {
          for (let k = 0; w.clock.now() < stop; k++) {
            const [op, args] = w.rand() < 0.75 ? ["order", { units: 1 + Math.floor(w.rand() ** 3 * 5), cents: 1 + Math.floor(w.rand() * 20) }] as const : ["refund", { units: 2 }] as const;
            const o = await w.client.call(REGIONS[Math.floor(w.rand() * 5)]!, op, args, { key: `${u}-${k}`, first: true });
            if (!o.ok) refused++;
            else if (op === "refund") refunds += 2;
            else if ((o.value as any).ok) for (const t of (o.value as any).units) (units.has(t) ? twice++ : units.add(t)), sold++;
            await w.clock.sleep(w.rand() * 100);
          }
        };
        const chaos = async () => {
          while (w.clock.now() < stop) {
            await w.clock.sleep(400 + w.rand() * 500);
            const all = [...w.nodes.keys()];
            w.crash(all[Math.floor(w.rand() * all.length)]!, w.rand() * 200);
            if (w.rand() < 0.3) void w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
          }
          calm = true;
        };
        await Promise.all([chaos(), ...Array.from({ length: 15 }, (_, u) => user(u))]);
        await w.clock.sleep(9000);
        const a = (await w.client.audit())!;
        expect(a.problems, `seed ${seed}`).toEqual([]);
        expect(a.missing, `seed ${seed}`).toEqual([]);
        expect(twice, `seed ${seed}`).toBe(0);
        const s = settled(Kinds, a.state);
        for (const q of ["stock", "cents"] as const) {
          const p = a.pools[q]!;
          const held = p.pool + Object.values(p.shares).reduce((x, y) => x + y, 0);
          expect(p.unissued, `seed ${seed} ${q}`).toBe(0);
          expect(s[q].value(), `seed ${seed} ${q}: the state and the books agree`).toBe(held);
          expect(p.minted - p.spent, `seed ${seed} ${q}`).toBe(held);
        }
        expect(a.pools.stock!.minted, `seed ${seed}`).toBeGreaterThanOrEqual(300 + refunds);
        expect(a.pools.stock!.spent, `seed ${seed}`).toBeGreaterThanOrEqual(units.size);
      }, 1e9);
    }
    expect(sold).toBeGreaterThan(100 * SEEDS);
  });
});

describe("keyed calls", () => {
  it("the router repeats a keyed call after an ambiguous failure, and never an unkeyed write", async () => {
    let lose = 0;
    let sent = 0;
    const w = new SimWorld(TicketSale.core, { seed: 3, config: PIN, fault: (m) => (m.method === "op" ? (sent++, lose-- > 0 ? "reply" : null) : null) });
    await w.run(async () => {
      const sales = typedClient(TicketSale, w.client);
      await sales.create("s", { tickets: 10 });
      for (const region of ["eu", "us-east"]) {
        const sale = sales.get("s", { region });
        for (const first of [true, false]) {
          lose = 1;
          expect((await sale.buy({ userId: "ann" }, { key: `${region}${first}`, first })).soldOut).toBe(false);
        }
        lose = 1;
        sent = 0;
        await expect(sale.buy({ userId: "bob" })).rejects.toMatchObject({ ran: "unknown", retryable: false });
        expect(sent).toBe(1);
        lose = 1;
        await expect(sale.addTickets({ n: 1 })).rejects.toMatchObject({ ran: "unknown", retryable: false });
      }
      await w.clock.sleep(500);
      const { state } = (await sales.admin("s").audit())!;
      const users = state.sales.value().map((x) => x.userId);
      expect(users.filter((u) => u === "ann")).toHaveLength(4);
      expect(users.filter((u) => u === "bob")).toHaveLength(2); // both ran: only the reply was lost
      expect(state.released.value()).toBe(12);
    });
  });

  it("a later 'did not run' does not hide that an earlier attempt may have", async () => {
    const w = new SimWorld(TicketSale.core, { seed: 3, config: PIN });
    await w.run(async () => {
      await w.client.create({ tickets: 10 });
      const inner = w.net.call;
      let n = 0;
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => {
        if (m !== "op") return inner(f, t, m, a);
        if (n++ === 0) return Promise.reject(new Error("lost"));
        return Promise.resolve({ ok: false, reason: "overloaded", code: "overloaded", ran: "no", retryable: true });
      };
      expect(await w.client.call("eu", "addTickets", { n: 1 }, { key: "k", first: true })).toMatchObject({ code: "overloaded", ran: "unknown", retryable: true });
      expect(n).toBe(5);
    });
  });

  it("with the router's own retries, keyed calls run exactly once under loss, crashes and leader moves", async () => {
    let healed = 0, given = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(TicketSale.core, {
        seed,
        latency: { scale: [0.3, 1, 2][seed % 3] },
        config: { gossipMs: [20, 50, 100][seed % 3], retireAfterMs: 1500, leaderCooldownMs: 1500, spawnOpsPerSec: 5 },
        fault: (m) => (!calm && w.rand() < (m.method === "op" ? 0.15 : 0.03) ? (w.rand() < 0.5 ? "request" : "reply") : null),
      });
      await w.run(async () => {
        while (!(await w.client.create({ tickets: 5000 }).then(() => true, () => false)));
        const stop = w.clock.now() + 5000;
        const yes = new Set<string>(), no = new Set<string>();
        const user = async (u: number) => {
          for (let k = 0; w.clock.now() < stop; k++) {
            const key = `${u}-${k}`;
            const first = w.rand() < 0.7;
            const o = await w.client.call(REGIONS[Math.floor(w.rand() * 5)]!, "buy", { userId: key }, { key, first });
            if (o.ok) yes.add(key), (o.replayed && healed++);
            else if (o.ran === "no") no.add(key);
            else given++;
            await w.clock.sleep(w.rand() * 50);
          }
        };
        const chaos = async () => {
          while (w.clock.now() < stop) {
            await w.clock.sleep(300 + w.rand() * 600);
            const all = [...w.nodes.keys()];
            if (w.rand() < 0.5) w.crash(all[Math.floor(w.rand() * all.length)]!, w.rand() * 200);
            else void w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
          }
          calm = true;
        };
        await Promise.all([chaos(), ...Array.from({ length: 15 }, (_, u) => user(u))]);
        await w.clock.sleep(9000);
        const a = (await w.client.audit())!;
        expect(a.problems, `seed ${seed}`).toEqual([]);
        const buyers = settled(TicketSale, a.state).sales.value().map((x) => x.userId);
        expect(new Set(buyers).size, `seed ${seed}: one ticket per key`).toBe(buyers.length);
        const got = new Set(buyers);
        for (const k of yes) expect(got.has(k), `seed ${seed}: ${k} was acknowledged`).toBe(true);
        for (const k of no) expect(got.has(k), `seed ${seed}: ${k} was said not to have run`).toBe(false);
        expect(yes.size).toBeGreaterThan(50);
      }, 1e9);
    }
    expect(healed).toBeGreaterThan(5 * SEEDS); // answers that used to be "unknown"
    expect(given).toBeLessThan(healed / 5);
  });
});

describe("versions", () => {
  const methods = ({ merge, read }: any) => ({ hit: merge((s: any) => s.hits.add(1)), get: read((s: any) => s.hits.peek()) });
  const V1 = defineElastic({ name: "Page", state: { count: counter(), junk: log<string>() }, create() {}, methods: ({ merge, read }) => ({ hit: merge((s) => (s.count.add(1), s.junk.append("x"))), get: read((s) => s.count.peek()) }) });
  /** `count` is renamed and `junk` is gone. */
  const V2 = defineElastic({ name: "Page", version: 2, renamed: { hits: "count" }, removed: ["junk"], state: { hits: counter(), left: quantity() }, create() {}, methods });
  const Changed = defineElastic({ name: "Page", version: 2, state: { count: max(), junk: log<string>() }, create() {}, methods: ({ read }) => ({ get: read((s) => s.count.peek()) }) });

  it("a field is added, renamed and removed in a rolling deploy, and no acknowledged write is lost", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      let calm = false;
      const w: SimWorld = new SimWorld(V1.core, { seed, config: { gossipMs: 50, spawnOpsPerSec: 5, leaderCooldownMs: 1000 }, fault: () => (!calm && w.rand() < 0.01 ? "reply" : null) });
      await w.run(async () => {
        while (!(await w.client.create({}).then(() => true, () => false)));
        const routers = [w.client, w.router({ def: V2.core })];
        let acked = 0;
        let on = true;
        const users = Array.from({ length: 10 }, async () => {
          while (on) {
            if ((await routers[w.rand() < 0.5 ? 0 : 1]!.call(REGIONS[Math.floor(w.rand() * 5)]!, "hit", {})).ok) acked++;
            await w.clock.sleep(20 + w.rand() * 30);
          }
        });
        await w.clock.sleep(1500);
        for (const n of w.nodes.keys()) (w as any).code.set(n, V1.core);
        w.def = V2.core;
        for (;;) {
          const old = [...w.nodes].filter(([, n]) => (n as any).deps.def === V1.core).map(([n]) => n);
          if (!old.length) break;
          w.upgrade(old[Math.floor(w.rand() * old.length)]!, V2.core, w.rand() * 100);
          await w.clock.sleep(200 + w.rand() * 300);
          if (w.rand() < 0.3) void w.client.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
        }
        on = false;
        await Promise.all(users);
        calm = true;
        await w.clock.sleep(6000);
        const a = (await routers[1]!.audit())!;
        expect(a.problems, `seed ${seed}`).toEqual([]);
        expect(settled(V2, a.state).hits.value(), `seed ${seed}`).toBeGreaterThanOrEqual(acked);
        expect(Object.keys(a.state).sort()).toEqual(["hits", "left"]);
        expect(acked).toBeGreaterThan(200);
      }, 1e9);
    }
  });

  it("a field cannot change its kind under the same name: the old state is refused, not garbled", () =>
    pinned(V1, 1, async (w) => {
      await w.client.create({});
      for (let i = 0; i < 3; i++) await w.client.call("us-east", "hit", {});
      const l = leader(w).name;
      w.upgrade(l, Changed.core);
      await w.clock.sleep(500);
      expect(await w.client.call("us-east", "get", {})).toMatchObject({ ok: false, code: "version", ran: "no", detail: expect.stringMatching(/count is a max here and count a counter there/) });
      w.upgrade(l, V1.core);
      await w.clock.sleep(500);
      expect(await w.client.call("us-east", "get", {})).toMatchObject({ value: 3 });
    }));
});

describe("the test kit", () => {
  it("a unit test in ten lines: 150 buyers in five regions, 100 tickets", async () => {
    const w = simulate(TicketSale, { seed: 1 });
    await w.create("s", { tickets: 100 });
    const out = await Promise.all(Array.from({ length: 150 }, (_, i) => w.get("s", { region: w.regions[i % 5]! }).buy({ userId: `u${i}` })));
    const ids = out.flatMap((r) => (r.soldOut ? [] : [r.ticketId]));
    expect(ids).toHaveLength(100);
    expect(new Set(ids).size).toBe(100);
    expect(auditSale(await w.exact("s"))).toMatchObject({ ok: true, sold: 100 });
  });

  it("starts with a copy everywhere, repeats exactly from its seed, and reports failures as ElasticError", async () => {
    const run = async () => {
      const w = simulate(TicketSale, { seed: 4 });
      await w.create("a", { tickets: 9 });
      await w.create("b", { tickets: 9 });
      expect(await w.create("a", { tickets: 5 })).toEqual({ created: false });
      const copies = (await w.admin("a").topology())!.copies;
      expect(new Set(copies.map((c) => names.regionOf(c.name)))).toEqual(new Set(w.regions));
      const got = await Promise.all(w.regions.map((region) => w.get("a", { region }).buy({ userId: "x" })));
      await expect(w.get("nobody", { region: "eu" }).stock()).rejects.toBeInstanceOf(ElasticError);
      await expect(w.get("a", { region: "mars" }).stock()).rejects.toMatchObject({ code: "bad_argument", ran: "no", detail: "unknown region mars" });
      expect(await w.destroy("b")).toEqual({ destroyed: true, silent: [] });
      return JSON.stringify([got, (await w.exact("a")).sales.value()]);
    };
    expect(await run()).toBe(await run());
  });

  const OnePer = defineElastic({
    name: "OnePer",
    state: { stock: quantity(), sales: log<string>(), open: register(true), total: counter(), published: register<number | null>(null) },
    create: (s, p: { n: number }) => s.stock.put(p.n),
    methods: ({ merge, exclusive }) => ({
      buyOnce: merge((s, a: { user: string }) => {
        if (s.sales.peek().includes(a.user)) return "already"; // a decision from old data
        if (!s.stock.take(1)) return "sold out";
        s.sales.append(a.user);
        return "ok";
      }),
      vote: merge((s) => (s.open.peek() ? (s.total.add(1), true) : false)),
      close: exclusive((s) => (s.open.set(false), s.published.set(s.total.peek()))),
    }),
  });
  const user = (r: () => number) => ({ user: `u${Math.floor(r() * 3)}` });

  it("explore finds a merge that decides from a peek, by pairs and by rule", async () => {
    const byPairs = await explore(OnePer, { params: { n: 30 }, calls: { buyOnce: user } });
    expect(byPairs.ok).toBe(false);
    expect(byPairs.failures[0]).toMatchObject({ kind: "state", methods: ["buyOnce", "buyOnce"] });
    expect(byPairs.failures[0]!.calls).toHaveLength(2); // shortened to the two calls that clash
    const once = (s: { sales: { value(): readonly string[] } }) => new Set(s.sales.value()).size === s.sales.value().length;
    const byRule = await explore(OnePer, { params: { n: 30 }, calls: { buyOnce: user }, rule: once });
    expect(byRule.failures.map((f) => f.kind)).toContain("rule");
    expect(byRule.failures.find((f) => f.why.includes("simulated"))!.calls).toHaveLength(2);
    expect(byRule.report).toMatch(/buyOnce/);
  });

  it("explore finds two methods that break each other, though each is fine with itself", async () => {
    const calls = { vote: () => undefined, close: () => undefined };
    const rule = (s: any) => s.published.value() === null || s.published.value() === s.total.value();
    expect((await explore(OnePer, { params: { n: 3 }, calls: { vote: calls.vote }, rule })).ok).toBe(true);
    const r = await explore(OnePer, { params: { n: 3 }, calls, rule });
    expect(r.failures[0]).toMatchObject({ kind: "rule", methods: ["vote", "close"] });
  });

  it("explore passes the ticket sale, and says which calls need a key", async () => {
    const r = await explore(TicketSale, {
      params: { tickets: 5 },
      calls: { buy: (x) => ({ userId: `u${Math.floor(x() * 3)}` }), join: () => ({ userId: "u" }), addTickets: (x) => ({ n: Math.floor(x() * 3) }) },
      rule: (s) => s.sales.value().length + s.stock.value() === s.released.value() && auditSale(s).ok,
    });
    expect(r.report).toBe("");
    expect(r.needKey.sort()).toEqual(["addTickets", "buy", "join"]);
  });
});
