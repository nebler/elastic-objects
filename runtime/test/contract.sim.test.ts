/** CONTRACT.md: every sentence points at a test that exists. The sentences that no other file tests are tested here. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TicketSale } from "../examples/ticket-sale.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld } from "../src/core/sim.js";
import { settled } from "../src/core/elastic.js";
import { typedClient } from "../src/core/typed.js";
import { counter, defineElastic, quantity } from "../src/index.js";
import { simulate } from "../src/testing.js";

const here = (path: string) => join(dirname(fileURLToPath(import.meta.url)), path);
const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };

/** A sale with a copy in eu and in asia, and nothing that moves by itself. */
const pinned = (f: (w: SimWorld, sales: ReturnType<typeof client>) => Promise<void>, config = {}) => {
  const w = new SimWorld(TicketSale.core, { seed: 7, jitter: 0, config: { ...PIN, ...config } });
  return w.run(async () => {
    const sales = client(w);
    await sales.create("s", { tickets: 40 });
    const l = [...w.nodes.values()].find((x) => x instanceof Leader) as Leader;
    for (const r of ["eu", "asia"]) await l.spawnCopy(r);
    await sales.admin("s").topology();
    await w.clock.sleep(500);
    await f(w, sales);
  }, 1e9);
};
const client = (w: SimWorld, router = w.client) => typedClient(TicketSale, router);

describe("the document", () => {
  const text = readFileSync(here("../CONTRACT.md"), "utf8");
  const rows = [...text.matchAll(/^\| ([a-z ]+) \| (\S+\.ts) \| (.+) \|$/gm)].map(([, ref, file, name]) => ({ ref: ref!, file: file!, name: name! }));

  it("names tests that exist, and uses every one", () => {
    expect(rows.length).toBeGreaterThan(30);
    for (const { ref, file, name } of rows) {
      const path = here(file);
      expect(existsSync(path), `${ref}: ${file}`).toBe(true);
      expect(readFileSync(path, "utf8").replaceAll("\\'", "'"), `${ref}: ${file}`).toContain(name);
      expect(text, ref).toContain(`[${ref}]`);
    }
  });

  it("backs every sentence of the promises", () => {
    const known = new Set(rows.map((r) => r.ref));
    const promises = text.slice(text.indexOf("**Every call.**"), text.indexOf("## Not promised"));
    for (const [, ref] of promises.matchAll(/\[([a-z ]+)\]/g)) expect(known.has(ref!), ref).toBe(true);
    // A sentence without a reference must belong to one: it explains the sentence before or after it.
    for (const paragraph of promises.split("\n\n").filter(Boolean)) {
      const sentences = paragraph.replace(/^\*\*[^*]+\*\* /, "").split(/(?<=[.\]]) (?=[A-Z`])/);
      expect(sentences.filter((s) => s.includes("[")).length / sentences.length, paragraph.slice(0, 40)).toBeGreaterThanOrEqual(0.6);
    }
  });
});

describe("sentences", () => {
  it("a method that waits for units runs again, and one run counts", async () => {
    let runs = 0;
    const Twice = defineElastic({
      name: "Twice",
      state: { stock: quantity(), n: counter() },
      create: (s, p: { units: number }) => s.stock.put(p.units),
      methods: ({ merge }) => ({
        takeAll: merge((s, a: { units: number }) => {
          runs++;
          s.n.add(1);
          return s.stock.take(a.units)?.count ?? 0;
        }),
      }),
    });
    const w = simulate(Twice);
    await w.create("x", { units: 50 });
    expect(await w.get("x", { region: "eu" }).takeAll({ units: 50 })).toBe(50);
    expect(runs).toBeGreaterThan(1);
    expect((await w.exact("x")).n.value()).toBe(1);
  });

  it("a read sees its own copy's writes, and may go back in time on another", async () => {
    const w = simulate(TicketSale);
    await w.create("s", { tickets: 100 });
    await w.get("s", { region: "eu" }).buy({ userId: "ann" });
    expect((await w.get("s", { region: "eu" }).stock()).remaining).toBe(99);
    expect((await w.get("s", { region: "asia" }).stock()).remaining).toBe(100);
    await w.settle();
    expect((await w.get("s", { region: "asia" }).stock()).remaining).toBe(99);
  });

  it("the staleness bound grows while a copy is out of contact", () =>
    pinned(async (w, sales) => {
      const read = async () => (await sales.get("s", { region: "asia" }).stock()).stalenessMs;
      const before = await read();
      expect(before).toBeLessThan(3000);
      w.crash([...w.nodes.keys()].find((n) => n.includes("/copy/eu/"))!);
      await w.clock.sleep(20_000);
      expect(await read()).toBeGreaterThan(15_000);
    }));

  it("a merge waits for nobody, a take waits only if units are missing", () =>
    pinned(async (w, sales) => {
      const eu = sales.get("s", { region: "eu" });
      const time = async (f: () => Promise<unknown>) => {
        const t0 = w.clock.now();
        await f();
        return w.clock.now() - t0;
      };
      const near = 20; // ms; the leader is 80 ms away
      expect(await time(() => eu.join({ userId: "a" }))).toBeLessThan(near);
      expect(await time(() => eu.buy({ userId: "a" }))).toBeLessThan(near);
      const waits: number[] = [];
      for (let i = 0; i < 38; i++) waits.push(await time(() => eu.buy({ userId: "a" })));
      expect(Math.max(...waits)).toBeGreaterThan(80); // it had to ask for the last ones
    }));

  it("copies go on selling while a method that sees everything acknowledged runs", async () => {
    const Tally = defineElastic({
      name: "Tally",
      state: { n: counter() },
      create() {},
      methods: ({ merge, exclusive }) => ({ add: merge((s) => s.n.add(1)), count: exclusive({ sees: "acknowledged" }, (s) => s.n.value()) }),
    });
    const w = simulate(Tally, { seed: 2 });
    await w.create("t", {});
    const [eu, us] = [w.get("t", { region: "eu" }), w.get("t", { region: "us-east" })];
    for (let i = 0; i < 5; i++) await eu.add();
    let accepted = 0;
    let counting = true;
    const more = (async () => {
      while (counting) (await eu.add(), counting && accepted++);
    })();
    const counted = await us.count();
    counting = false;
    await more;
    expect(accepted).toBeGreaterThan(0);
    expect(counted).toBeGreaterThanOrEqual(5);
    expect(counted).toBeLessThan((await w.exact("t")).n.value());
  });

  it("with first: true the nearest copy runs a merge at once, without it the leader does after asking", () =>
    pinned(async (w, sales) => {
      const eu = [...w.nodes.keys()].find((n) => n.includes("/copy/eu/"))!;
      const seeks: string[] = [];
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => (m === "seek" && seeks.push(t), inner(f, t, m, a));
      const timed = async (o: object) => {
        const t0 = w.clock.now();
        const out = await w.client.get("s").call("eu", "join", { userId: "a" }, o);
        return { served: (out as any).served as string, ms: w.clock.now() - t0 };
      };
      const fast = await timed({ key: "a", first: true });
      expect(fast.served).toBe(eu);
      expect(fast.ms).toBeLessThan(20);
      expect(seeks).toEqual([]);
      const slow = await timed({ key: "b" });
      expect(slow.served).toContain("/leader/");
      expect(slow.ms).toBeGreaterThan(200); // eu to us-east and back, and from there to asia and back
      expect(seeks.length).toBe(2);
      expect(await sales.admin("s").audit()).toMatchObject({ consistent: true });
    }));

  it("a full key table refuses calls with a new key, and nothing else", () =>
    pinned(
      async (w, sales) => {
        const s = sales.get("s", { region: "eu" });
        for (let i = 0; i < 10; i++) await sales.get("s", { region: "us-east" }).addTickets({ n: 1 }, { key: `k${i}` });
        await w.clock.sleep(1500); // the copies hear of it with their next heartbeat
        await expect(s.join({ userId: "a" }, { key: "new", first: true })).rejects.toMatchObject({ code: "overloaded", ran: "no", retryable: true });
        await expect(s.addTickets({ n: 1 }, { key: "new" })).rejects.toMatchObject({ code: "overloaded", ran: "no", retryable: true });
        // Nobody has asked the copies whether they ran it.
        await expect(s.join({ userId: "a" }, { key: "new" })).rejects.toMatchObject({ code: "overloaded", ran: "unknown", retryable: true });
        await sales.get("s", { region: "us-east" }).addTickets({ n: 1 }, { key: "k0" }); // known: answered
        await s.join({ userId: "a" });
        await s.buy({ userId: "a" });
        await s.addTickets({ n: 1 });
        await s.stock();
        await sales.admin("s").moveLeader("asia");
        expect(await sales.admin("s").audit()).toMatchObject({ consistent: true, quantities: { stock: { minted: 51, spent: 1 } } });
        expect(await sales.destroy("s")).toEqual({ destroyed: true, silent: [] });
        await sales.create("s", { tickets: 1 });
        await s.buy({ userId: "a" }, { key: "new" });
      },
      { keys: { max: 10 } },
    ));

  it("a method can be added in a rolling deploy: until its node is upgraded a call to it says that it did not run", async () => {
    const state = { n: counter() };
    const Old = defineElastic({ name: "M", state, create() {}, methods: ({ merge }) => ({ add: merge((s) => s.n.add(1)) }) });
    const New = defineElastic({ name: "M", state, create() {}, methods: ({ merge, exclusive }) => ({ add: merge((s) => s.n.add(1)), twice: merge((s) => s.n.add(2)), reset: exclusive((s) => s.n.add(100)) }) });
    const w = new SimWorld(Old.core, { seed: 3, config: PIN });
    await w.run(async () => {
      await w.client.create({});
      const l = [...w.nodes.values()].find((x) => x instanceof Leader) as Leader;
      const eu = await l.spawnCopy("eu");
      await w.client.topology(true);
      const c = w.router({ def: New.core });
      for (const op of ["twice", "reset"]) expect(await c.call("eu", op, {})).toMatchObject({ code: "unknown_op", ran: "no" });
      w.upgrade(eu, New.core);
      await w.clock.sleep(500);
      expect(await c.call("eu", "twice", {})).toMatchObject({ ok: true, served: eu });
      expect(await c.call("eu", "reset", {})).toMatchObject({ code: "unknown_op", ran: "no" });
      await w.clock.sleep(500);
      w.upgrade(l.name, New.core);
      await w.clock.sleep(500);
      expect(await c.call("eu", "reset", {})).toMatchObject({ ok: true });
      expect(settled(New, (await w.client.audit())!.state).n.value()).toBe(102);
    }, 1e9);
  });

  it("a key belongs to one life of an object", () =>
    pinned(async (_w, sales) => {
      const eu = sales.get("s", { region: "eu" });
      const a = await eu.buy({ userId: "ann" }, { key: "k" });
      expect(await eu.buy({ userId: "ann" }, { key: "k" })).toEqual(a);
      await sales.destroy("s");
      await sales.create("s", { tickets: 5 });
      expect((await eu.buy({ userId: "ann" }, { key: "k" })).soldOut).toBe(false);
      expect((await sales.admin("s").audit())!.state.sales.value()).toHaveLength(1); // it ran again, for the new object
    }));

  it("once destroy has returned, nobody is answered any more, not even through an old route", () =>
    pinned(async (w, sales) => {
      const calls: { sent: number; ok: boolean; at: number; code?: string }[] = [];
      let stop = false;
      // Routers that keep their old routes, in every region, through the whole destroy.
      const users = ["eu", "asia", "us-east", "eu", "asia"].map(async (region, i) => {
        const s = client(w, w.router()).get("s", { region });
        for (let k = 0; !stop; k++) {
          const sent = w.clock.now();
          const ok = (code?: string) => calls.push({ sent, ok: !code, at: w.clock.now(), code });
          await (k % 3 === 0 ? s.stock() : k % 3 === 1 ? s.join({ userId: "u" }) : s.buy({ userId: "u" }, i > 2 ? { key: `${i}-${k}`, first: true } : {})).then(() => ok(), (e) => ok(e.code));
          await w.clock.sleep(5);
        }
      });
      await w.clock.sleep(200);
      expect(await sales.destroy("s")).toEqual({ destroyed: true, silent: [] });
      const done = w.clock.now();
      await w.clock.sleep(3000);
      stop = true;
      await Promise.all(users);
      expect(calls.filter((c) => c.ok).length).toBeGreaterThan(20);
      const after = calls.filter((c) => c.sent >= done);
      expect(after.length).toBeGreaterThan(20);
      expect(new Set(after.map((c) => c.code))).toEqual(new Set(["not_found"]));
    }));

  it("destroy names the copies that it could not reach, and they stop once they can be", () =>
    pinned(async (w, sales) => {
      const eu = [...w.nodes.keys()].find((n) => n.includes("/copy/eu/"))!;
      const old = client(w, w.router()).get("s", { region: "eu" });
      await old.stock();
      const inner = w.net.call.bind(w.net) as any;
      let cut = true; // eu is cut off from the other nodes, but not from its users
      (w.net as any).call = (f: string, t: string, m: string, a: unknown) => (cut && m !== "op" && (t === eu || f === "eu") ? Promise.reject(new Error("cut")) : inner(f, t, m, a));
      expect(await sales.destroy("s")).toEqual({ destroyed: true, silent: [eu] });
      await old.join({ userId: "lost" });
      cut = false;
      await w.clock.sleep(2000);
      await expect(old.join({ userId: "later" })).rejects.toMatchObject({ code: "not_found", ran: "no" });
    }));
});
