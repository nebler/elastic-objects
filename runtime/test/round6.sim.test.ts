/** Defects that the stress harness found by itself (`plan/assurance.md`), each as a direct test. Each failed before its fix. */
import { describe, expect, it } from "vitest";
import { type Elastic, settled } from "../src/core/elastic.js";
import { Leader } from "../src/core/leader.js";
import { SimWorld, type SimOptions } from "../src/core/sim.js";
import { counter, defineElastic, log, quantity } from "../src/index.js";

const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const HOME = "us-east";
const leader = (w: SimWorld) => [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo && !(x as any).retired) as Leader;

const Thing = defineElastic({
  name: "Thing",
  state: { n: counter(), q: quantity(), words: log<string>() },
  create: (s, p: { q?: number }) => s.q.put(p.q ?? 0),
  methods: ({ read, merge }) => ({
    look: read((s) => ({ n: s.n.peek(), words: [...s.words.peek()] })),
    add: merge((s, v: string) => (s.n.add(1), s.words.append(v))),
    take: merge((s, n: number) => s.q.take(n)?.count ?? null),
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

describe("versions", () => {
  // Stress seed 38 at the time: a read showed counters without the records of the same calls.
  it("a copy older than its leader sends whole writes, also in a field that the leader has renamed", () => {
    const Next = defineElastic({
      name: "Thing",
      version: 2,
      renamed: { text: "words" },
      state: { n: counter(), q: quantity(), text: log<string>() },
      create() {},
      methods: ({ read, merge }) => ({ look: read((s) => ({ n: s.n.peek(), words: [...s.text.peek()] })), add: merge((s, v: string) => (s.n.add(1), s.text.append(v))) }),
    });
    return on({ config: { gossipMs: 500 } }, async (w, call) => {
      const [eu] = await start(w);
      // The answers to gossip are slow, so the copy goes on writing while the news of the leader's version is on its way.
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = async (f: string, t: string, m: string, a: unknown) => {
        const r = await inner(f, t, m, a);
        if (m === "gossip") await w.clock.sleep(400);
        return r;
      };
      w.upgrade(leader(w).name, Next.core);
      let writes = 0;
      while (((await call("eu", "add", "a")) as any).served === eu) (writes++, await w.clock.sleep(50));
      expect(writes).toBeGreaterThan(3);
      await w.clock.sleep(2000);
      const seen = await call(HOME, "look");
      expect(seen.value).toEqual({ n: writes + 1, words: Array(writes + 1).fill("a") });
      // An old copy can also finish: it keeps nothing back for ever.
      leader(w).retireCopy(eu!);
      await w.clock.sleep(5000);
      expect((leader(w) as any).unlisted.size).toBe(0);
    });
  });
});

describe("a copy that learns, while a call waits, that its leader is newer", () => {
  const Next = defineElastic({ name: "Thing", version: 2, state: Thing.state, create() {}, methods: ({ read, merge }) => ({ look: read((s) => ({ n: s.n.peek(), words: [...s.words.peek()] })), add: merge((s, v: string) => (s.n.add(1), s.words.append(v))) }) });
  // Stress seed 106 at the time: a read "10 ms old" missed a write that was acknowledged 300 ms before.
  it("does not serve a read whose state is older than it says", () =>
    on({ config: { gossipMs: 100, idleGossipMs: 100, cpuMs: { read: 600 } } }, async (w, call) => {
      await start(w);
      const slow = call("eu", "look");
      await w.clock.sleep(30); // it waits for the CPU of the copy
      w.upgrade(leader(w).name, Next.core);
      expect(await call(HOME, "add", "a")).toMatchObject({ ok: true });
      const acked = w.clock.now();
      const seen = await slow;
      const age = w.clock.now() - acked;
      expect(age).toBeGreaterThan(200);
      if (seen.value.n === 0) expect(seen.stalenessMs).toBeGreaterThan(age - 100);
    }));
});

describe("a message that is delivered twice", () => {
  // Found by the failover work (`plan/failover.md`), and then by the stress harness once it repeated calls too.
  const twice = (between: (w: SimWorld, eu: string, deaf: (on: boolean) => void) => Promise<void>, before?: (w: SimWorld, eu: string, deaf: (on: boolean) => void) => Promise<void>) => {
    let deaf = false;
    return on({ fault: (m) => (deaf && m.method === "gossip" ? "request" : null) }, async (w) => {
      const [eu] = await start(w);
      const op = { op: "add", args: "a", origin: "eu", key: "k", first: true };
      const set = (x: boolean) => void (deaf = x);
      await before?.(w, eu!, set);
      const a = await w.net.call("eu", eu!, "op", op);
      await between(w, eu!, set);
      const b = await w.net.call("eu", eu!, "op", op);
      expect([a.ok, b.ok]).toEqual([true, true]);
      set(false);
      await w.clock.sleep(3000);
      expect(settled(Thing, (await w.client.audit())!.state).n.value()).toBe(1);
    });
  };
  it("a keyed merge with first: true runs once, if the copy forwarded it the first time", () =>
    twice(
      async (w, _eu, deaf) => (deaf(false), w.clock.sleep(1500)),
      async (w, eu, deaf) => (deaf(true), w.crash(eu, 0)), // it has to sync first, cannot, and forwards
    ));
  it("and if the copy ran it the first time, and forwards the second one because it is retiring", () =>
    twice(async (w, eu, deaf) => {
      deaf(true);
      leader(w).retireCopy(eu);
      await w.clock.sleep(300);
    }));
  it("and if the copy forwarded it and then restarted", () =>
    twice(
      async (w, eu, deaf) => (w.crash(eu, 0), deaf(false), w.clock.sleep(1500)),
      async (w, eu, deaf) => (deaf(true), w.crash(eu, 0)),
    ));
});

describe("a repeat in a call of its own", () => {
  it("is not told 'did not run' by somebody who has not looked", () => {
    let lost: string | null = null;
    return on({ config: { gossipMs: 2000 }, fault: (m) => (m.method === lost ? "request" : null) }, async (w, call) => {
      const [eu] = await start(w);
      expect(await call("eu", "add", "a", { key: "k", first: true })).toMatchObject({ ok: true, served: eu });
      // The caller did not get that answer. It asks again, later and with a new router.
      lost = "topology";
      expect(await w.router().call("eu", "add", "a", { key: "k", timeoutMs: 500 })).toMatchObject({ ok: false, ran: "unknown", retryable: true });
      expect(await w.router().call("eu", "add", "b", { key: "new", first: true, timeoutMs: 500 })).toMatchObject({ ok: false, ran: "no" });
      lost = null;
      const again = await w.router().call("eu", "add", "a", { key: "k" });
      expect(again).toMatchObject({ ok: true, replayed: true });
      expect(again).not.toHaveProperty("sure");
    });
  });
});

describe("a repeat that reaches a leader which is moving", () => {
  it("is not told 'did not run' either: that leader has not looked the key up", () =>
    on({ config: { gossipMs: 2000 } }, async (w, call) => {
      await start(w);
      expect(await call("eu", "add", "a", { key: "k", first: true })).toMatchObject({ ok: true });
      (leader(w) as any).closeGate();
      expect(await call("eu", "add", "a", { key: "k" })).toMatchObject({ ok: false, ran: "unknown", retryable: true });
      expect(await call(HOME, "add", "b")).toMatchObject({ ok: false, ran: "no" }); // no key: it is about this call only
    }));
});

describe("writes that a copy kept back for a newer leader", () => {
  it("survive a crash of the copy while it offers them", () => {
    const Next = defineElastic({
      name: "Thing",
      state: { ...Thing.state, more: counter() },
      create() {},
      methods: ({ merge }) => ({ add: merge((s, _v: string) => (s.n.add(1), s.more.add(1))), other: merge((s) => s.n.add(1)) }),
    });
    let deaf = false;
    return on({ config: { gossipMs: 200 }, fault: (m) => (deaf && m.method === "gossip" ? "request" : null) }, async (w) => {
      const [eu] = await start(w);
      const add = (op = "add") => w.net.call("eu", eu!, "op", { op, args: "a", origin: "eu" });
      const copy = () => w.nodes.get(eu!) as any;
      w.upgrade(eu!, Next.core);
      await w.clock.sleep(1500);
      for (let i = 0; i < 2; i++) {
        expect(await add()).toMatchObject({ ok: true, served: eu }); // the first one goes into a checkpoint, the second into the log
        await w.clock.sleep(1500);
      }
      expect(copy().held).not.toBeNull();
      w.upgrade(leader(w).name, Next.core);
      while (!copy().leaderSig.f.includes("more")) await w.clock.sleep(1);
      deaf = true;
      while (!copy().offering) await w.clock.sleep(1);
      // Its commit writes down what is held just now. It does not touch the field, or its total would make up for a loss.
      expect(await add("other")).toMatchObject({ ok: true, served: eu });
      expect(copy().offering).not.toBeNull();
      w.crash(eu!, 0);
      deaf = false;
      await w.clock.sleep(3000);
      const { state } = (await w.client.audit())!;
      expect(settled(Next, state).more.value()).toBe(2);
      expect(settled(Next, state).n.value()).toBe(3);
    });
  });
});

describe("a merge that waits for the CPU of a retiring copy", () => {
  it("is not run after the copy's final message, wherever in between it comes", async () => {
    // Its copy retires `gap` ms after the call. Somewhere in this range the merge comes up while the final message is under way.
    for (let gap = 0; gap <= 380; gap += 20) {
      await on({ config: { gossipMs: 50, idleGossipMs: 100, cpuMs: { merge: 400 } } }, async (w, call) => {
        const [eu] = await start(w);
        const slow = call("eu", "add", "a");
        await w.clock.sleep(gap);
        leader(w).retireCopy(eu!);
        expect(await slow).toMatchObject({ ok: true });
        await w.clock.sleep(5000);
        expect(settled(Thing, (await w.client.audit())!.state).n.value(), `gap ${gap}`).toBe(1);
      });
    }
  });
});

describe("a keyed call with a route from before a reset", () => {
  it("goes on to the new object", () =>
    on({}, async (w) => {
      await start(w);
      const old = w.router();
      expect(await old.call("eu", "add", "a")).toMatchObject({ ok: true });
      await w.client.reset({ q: 1 });
      expect(await old.call("eu", "add", "b", { key: "k" })).toMatchObject({ ok: true });
    }));
});

describe("the router's own repeats", () => {
  // Stress seed 6 at the time: the last repeat left late, and reached a leader that had forgotten the key.
  it("leave within opTimeoutMs, also if the lookup before them is slow", () => {
    let bad = false;
    return on({ config: { opTimeoutMs: 2000 }, fault: (m) => (bad && m.method === "op" ? "reply" : null) }, async (w) => {
      await start(w);
      const began = w.clock.now();
      const sent: number[] = [];
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = async (f: string, t: string, m: string, a: unknown) => {
        if (m === "op") sent.push(w.clock.now() - began);
        const r = await inner(f, t, m, a);
        if (m === "topology") await w.clock.sleep(1500);
        return r;
      };
      bad = true;
      expect(await w.client.call("eu", "add", "a", { key: "k", timeoutMs: 9000 })).toMatchObject({ ok: false, ran: "unknown", retryable: true });
      expect(sent.length).toBeGreaterThan(1);
      expect(Math.max(...sent)).toBeLessThan(2000);
    });
  });
});

describe("audit", () => {
  it("does not take a destroy that overtakes it for a loss of units", () =>
    on({}, async (w, call) => {
      await start(w, 100, ["eu", "asia"]);
      for (let i = 0; i < 5; i++) await call("eu", "take", 1);
      const inner = w.net.call.bind(w.net) as any;
      (w.net as any).call = async (f: string, t: string, m: string, a: unknown) => {
        if (m === "report") await w.clock.sleep(500); // the copies are asked after they have stopped
        return inner(f, t, m, a);
      };
      const audit = w.client.audit().then((a) => a!.problems, (e) => e.code);
      await w.clock.sleep(100);
      await w.client.destroy();
      expect(await audit).toBe("retired");
    }));

  it("compares the state with the books, for every quantity", () =>
    on({}, async (w, call) => {
      const [eu] = await start(w, 100);
      for (let i = 0; i < 5; i++) await call("eu", "take", 1);
      await w.clock.sleep(1500);
      expect(await w.client.audit()).toMatchObject({ consistent: true });
      const l = leader(w);
      // A sale that the state shows and no token was spent for.
      l.state = settledPlus(l.state, `-${eu}`, 1);
      const a = (await w.client.audit())!;
      expect(a.consistent).toBe(false);
      expect(a.problems).toEqual(["q: the state shows 94 units (100 put, 6 taken), and the books 95 (100 and 5)"]);
      l.state = settledPlus(settledPlus(l.state, `-${eu}`, -1), "+create", 7);
      expect((await w.client.audit())!.problems).toEqual(["q: the state shows 102 units (107 put, 5 taken), and the books 95 (100 and 5)"]);
    }));

  it("compares nothing while a copy holds writes that the leader cannot read", () => {
    const Next = defineElastic({
      name: "Thing",
      state: { n: counter(), q: quantity(), words: log<string>(), more: counter() },
      create() {},
      methods: ({ merge }) => ({ take: merge((s, n: number) => (s.more.add(1), s.q.take(n)?.count ?? null)) }),
    });
    return on({ config: { gossipMs: 5000, idleGossipMs: 5000 } }, async (w) => {
      const [eu] = await start(w, 100);
      w.upgrade(eu!, Next.core);
      await w.clock.sleep(1000);
      expect(await w.router({ def: Next.core }).call("eu", "take", 1)).toMatchObject({ ok: true, served: eu });
      const { problems } = (await w.client.audit())!;
      expect(problems.length).toBe(1);
      expect(problems[0]).toMatch(/cannot read/);
    });
  });
});
const settledPlus = (state: any, slot: string, n: number) => ({ ...state, q: { ...state.q, [slot]: (state.q[slot] ?? 0) + n } });

describe("destroy", () => {
  // Stress seed 590 at the time.
  it("with the leader down, also stops a copy that was unlisted a moment ago, or names it", () =>
    on({ config: { spawnOpsPerSec: 1e9 }, fault: (m) => (m.method === "retire" && m.to.includes("/copy/") ? "request" : null) }, async (w) => {
      const [eu, asia] = await start(w, 0, ["eu", "asia"]);
      const old = w.router();
      for (const r of ["eu", "asia"]) expect(await old.call(r, "add", "x")).toMatchObject({ ok: true });
      const l = leader(w);
      l.retireCopy(eu!);
      l.retireCopy(asia!);
      await w.clock.sleep(20);
      w.crash(l.name);
      w.crash(asia!);
      const { silent } = await w.client.destroy();
      expect(silent.sort()).toEqual([asia, l.name].sort());
      expect((w.nodes.get(eu!) as any).retired).toBe(true);
      expect((await old.call("eu", "add", "y")).ok).toBe(false);
    }));
});

describe("a grant whose answer is lost", () => {
  // Stress seed 875 at the time: units stayed "on their way" for as long as nobody bought in that region.
  it("is fetched again even if nobody buys there, so that others can have the units", () => {
    let bad = true;
    return on({ fault: (m) => (bad && m.method === "borrow" ? "reply" : null) }, async (w, call) => {
      await start(w, 10);
      await w.clock.sleep(3000); // the copy has tried, and given up
      expect((await w.client.audit())!.inTransit).toBeGreaterThan(0);
      bad = false;
      await w.clock.sleep(1000);
      expect(await call(HOME, "take", 10)).toMatchObject({ value: 10 });
    });
  });
});

describe("create", () => {
  // Stress seeds 284 and 428 at the time: the leader moved often, and `create` failed for ever, though the object served.
  it("does not wait for the answer of a leader that has published itself", () =>
    on({ fault: (m) => (m.method === "init" && m.to.includes("/leader/") ? "reply" : null) }, async (w, call) => {
      expect(await w.client.create({ q: 5 })).toMatchObject({ created: true, epoch: 1 });
      expect(await call(HOME, "take", 5)).toMatchObject({ value: 5 });
      expect(await w.client.create({ q: 5 })).toMatchObject({ created: false, epoch: 1 });
      expect(w.clock.now()).toBeLessThan(5000);
    }));
});

describe("reset", () => {
  it("returns when the old copies have stopped, and names those that did not say so", () =>
    on({}, async (w, call) => {
      const [eu, asia] = await start(w, 10, ["eu", "asia"]);
      const old = w.router();
      for (const r of ["eu", "asia"]) expect(await old.call(r, "add", "x")).toMatchObject({ ok: true });
      const before = leader(w).name;
      expect(await w.client.reset({ q: 3 })).toEqual({ silent: [] });
      // Whoever still has the old route is answered by the new object, or not at all.
      for (const r of ["eu", "asia"]) {
        const o: any = await old.call(r, "add", "y");
        expect(o.ok ? o.served : "").not.toMatch(/\/1\/(copy|leader)\//);
      }
      expect([before, eu, asia].map((n) => (w.nodes.get(n!) as any).retired)).toEqual([true, true, true]);
      expect((await call(HOME, "take", 3)).value).toBe(3);

      const again = await leader(w).spawnCopy("eu");
      await w.client.topology(true);
      w.crash(again);
      expect(await w.client.reset({ q: 1 })).toEqual({ silent: [again] });
      const s = settled(Thing, (await w.client.audit())!.state);
      expect(s.q.value()).toBe(1);
    }));
});
