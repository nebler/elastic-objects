/** One transfer, with a loss or a crash at every step of it; and the group that crosses a boundary. */
import { expect, test } from "vitest";
import { check } from "../src/model.js";
import { type Move, type State, slots } from "../src/slots.js";
import { Owned } from "../src/systems.js";
import type { Venue } from "../src/venue.js";
import { World } from "../src/world.js";
import { Truth } from "../src/buyers.js";

const v: Venue = { seats: 40, perSection: 40, perRow: 20, perBlock: 10 };

async function small(copies = 1) {
  const problems: string[] = [];
  let w: World | null = null;
  w = new World(slots({ venue: v, cls: "owner", trace: true, trueNow: () => w?.clock.t ?? 0, onConflict: (x) => problems.push(x) }), { regions: ["us-east", "eu", "asia"], seed: 3 });
  const s = new Owned(w, v, { holdMs: 60_000, copiesPerRegion: copies });
  await w.sim.run(() => s.start());
  const at = (r: string) => s.copyFor(r, 0);
  const finish = async (): Promise<State> => {
    await w!.sim.advance(5000);
    const state = (await w!.sim.run(() => w!.sim.client.audit()))!.state as State;
    check(v, state, w!.clock.t, (x) => problems.push(x));
    for (const [name, x] of w!.sim.nodes) if (name.includes("/copy/")) check(v, (x as any).state, w!.clock.t, (p) => problems.push(`${name}: ${p}`));
    expect(problems).toEqual([]);
    return state;
  };
  return { w, s, at, finish };
}

for (const what of ["request", "reply", "crash giver", "crash taker"] as const) {
  test(`a transfer with a ${what.startsWith("crash") ? what : `lost ${what}`} at each step can be late, and never double or lose the block`, async () => {
    for (let step = 0; step < 8; step++) {
      const { w, s, at, finish } = await small();
      const run = <T>(f: () => Promise<T>) => w.sim.run(f);
      // eu owns block 0 and has sold a seat of it, then asia wants it.
      expect(await run(() => s.pull("eu", 0, at("eu")))).toBe(true);
      expect((await run(() => s.holdSeats("eu", "h1", [0]))).kind).toBe("ok");
      expect((await run(() => s.pay("eu", "h1", [0], at("eu")))).kind).toBe("ok");
      const real = w.sim.net.call;
      let n = 0;
      w.sim.net.call = async (from, to, method, args) => {
        const hit = method === "op" && n++ === step;
        if (hit && what === "request") throw new Error("lost");
        const crash = () => {
          const name = what === "crash giver" ? at("eu") : at("asia");
          if (!w.sim.isDown(name)) w.sim.crash(name, 200);
        };
        if (hit && what.startsWith("crash")) w.clock.after(3, crash);
        const r = await real(from, to, method, args);
        if (hit && what === "reply") throw new Error("lost");
        return r as any;
      };
      await run(() => s.pull("asia", 0, at("asia")));
      w.sim.net.call = real;
      await w.sim.advance(3000);
      // Whoever has it now, seat 0 is sold and the others are not, and asia gets what it asks for.
      expect((await run(() => s.holdSeats("asia", "h2", [0]))).kind).toBe("taken");
      expect((await run(() => s.holdSeats("asia", "h3", [1, 2]))).kind).toBe("ok");
      expect((await run(() => s.holdSeats("eu", "h4", [2]))).kind).toBe("taken");
      const state = await finish();
      const moves = Object.entries(state.trace).filter(([k]) => k.startsWith("b0:")).map(([, m]) => m as Move);
      expect(moves.length).toBeGreaterThanOrEqual(1);
    }
  });
}

test("a group across two owners: one of them first gets both blocks, then decides once", async () => {
  const { w, s, at, finish } = await small();
  const run = <T>(f: () => Promise<T>) => w.sim.run(f);
  await run(() => s.pull("eu", 0, at("eu")));
  await run(() => s.pull("asia", 1, at("asia")));
  const group = [8, 9, 10, 11];
  const [a, b] = await run(() => Promise.all([s.holdSeats("eu", "a", group), s.holdSeats("asia", "b", group)]));
  expect([a.kind, b.kind].sort()).toEqual(["ok", "taken"]);
  const winner = a.kind === "ok" ? "a" : "b";
  // The blocks part again. The payment brings them together, or nobody would know whether all four are paid.
  await run(() => s.pull("eu", 0, at("eu")));
  await run(() => s.pull("asia", 1, at("asia")));
  expect((await run(() => s.pay("us-east", winner, group, at("us-east")))).kind).toBe("ok");
  expect((await finish()).rows[0]!.s[8]![1]).toBe(2);
});

test("an owner that is cut off keeps its seats: nobody else can sell them, or say that there are none", async () => {
  const { w, s, at, finish } = await small();
  const run = <T>(f: () => Promise<T>) => w.sim.run(f);
  for (const b of [0, 1, 2, 3]) expect(await run(() => s.pull("eu", b, at("eu")))).toBe(true);
  await w.sim.advance(500);
  w.cut.add("eu");
  const far = await run(() => s.hold("asia", "x", 0, 2));
  expect(far).toMatchObject({ kind: "failed", code: "unreachable" });
  expect((await run(() => s.hold("eu", "y", 0, 2))).kind).toBe("ok"); // its own buyers notice nothing
  w.cut.clear();
  await w.sim.advance(1500);
  expect((await run(() => s.hold("asia", "z", 0, 2))).kind).toBe("ok");
  await finish();
});

test("the judge: a wrong 'none left' is found, and a right one is not", () => {
  const venue: Venue = { seats: 20, perSection: 20, perRow: 20, perBlock: 20 };
  const t = new Truth(venue);
  const ev = (seat: number, kind: "hold" | "pay" | "cancel", T: number, until = 0) => t.note(seat, { kind, h: "h", t: T, T, until, by: "", epoch: 0 });
  for (let i = 0; i < 20; i++) ev(i, "hold", 10, i === 5 ? 100 : 1000);
  const ask = (t0: number, t1: number, n = 1, section: number | null = 0) => ({ what: "best" as const, region: "eu", section, n, t0, t1, kind: "none", first: true });
  const asks = [ask(0, 5), ask(20, 90), ask(90, 110), ask(110, 120), ask(110, 120, 2), ask(110, 120, 1, null), ask(1001, 1002, 4)];
  t.judge(asks);
  expect(asks.map((a: any) => a.wrong)).toEqual([true, false, false, true, false, true, true]);
});
