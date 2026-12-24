/**
 * Port of reviews/api-sketch/probes.ts to runtime 0.2. Two changes only:
 * probe 4 prints the outcome (the op is now refused, so there is no value to
 * read), and probe 6 also retries with an idempotency key.
 * Run from the repo root: examples/node_modules/.bin/tsx reviews/round1/api-probes.ts
 */
import { classify } from "../../examples/lib/classify.js";
import { swarmParams } from "../../examples/lib/generators.js";
import { SwarmBoard } from "../../examples/agent-swarm/swarm-board.js";
import { TicketSale, auditSale } from "../../runtime/examples/ticket-sale.js";
import { type ElasticDef, defineElastic, lattice } from "../../runtime/src/core/define.js";
import { type SimOptions, SimWorld } from "../../runtime/src/core/sim.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const print = (title: string, facts: Record<string, unknown>) => console.log(`\n## ${title}\n${JSON.stringify(facts, null, 1)}`);
/** Read traffic until eu has a copy. */
async function warm(w: SimWorld, read: string, regions = ["eu"], args: unknown = {}) {
  for (let i = 0; i < 150; i++) {
    for (const r of regions) void w.client.call(r, read, args);
    await w.clock.sleep(20);
  }
}
const copyIn = async (w: SimWorld, region: string) => (await w.client.topology(true))!.copies.find((c) => c.region === region)?.name;
const world = <T>(def: ElasticDef, opts: SimOptions, f: (w: SimWorld) => Promise<T>) => {
  const w = new SimWorld(def, { seed: 7, ...opts });
  return w.run(() => f(w));
};
const held = (a: any) => a.pool + Object.values(a.shares as Record<string, number>).reduce((x, y) => x + y, 0);

/** An order for `qty` units: the obvious way to declare a multi-unit escrow op. */
const Orders = defineElastic<{ sold: Record<string, number> }, { units: number }>({
  name: "Orders",
  state: () => ({ sold: {} }),
  join: (a, b) => (lattice.maxMap(a.sold, b.sold), a),
  read: { sold: (s) => lattice.sum(s.sold) },
  escrow: {
    total: (p) => p.units,
    ops: {
      order: {
        take: (a: { qty: number }) => a.qty,
        apply: (s, a: { qty: number; explode?: boolean }, tokens, ctx) => {
          if (a.explode) throw new Error("bug in the handler");
          return { result: { shipped: a.qty, tokens: tokens.length }, delta: { sold: { [ctx.replica]: (s.sold[ctx.replica] ?? 0) + tokens.length } } };
        },
        exhausted: () => ({ soldOut: true }),
      },
    },
  },
});

// 1. A negative mint makes the runtime hand out the same token twice.
await world(TicketSale, {}, async (w) => {
  await w.client.reset({ tickets: 20 });
  await w.client.call("us-east", "addTickets", { n: -5 });
  await w.client.call("us-east", "addTickets", { n: 5 });
  const ids: number[] = [];
  for (let i = 0; i < 40; i++) {
    const r = (await w.client.call("us-east", "buy", { userId: `u${i}` })) as any;
    if (r.ok && !r.value.soldOut) ids.push(r.value.ticketId);
  }
  const a = (await w.client.audit())!;
  print("1. addTickets(-5), then addTickets(5), on 20 tickets", { sold: ids.length, distinctTickets: new Set(ids).size, auditSale: auditSale(a.state), minted: a.minted });
});

// 2. A quantity that is not a positive integer: free goods, and a copy that can never borrow again.
for (const [label, qty] of [["undefined (forgotten)", undefined], ["NaN (Number of a bad string)", NaN]] as const) {
  await world(Orders, {}, async (w) => {
    await w.client.reset({ units: 1000 });
    await warm(w, "sold");
    const eu = (qty: any) => w.client.call("eu", "order", { qty }) as Promise<any>;
    await eu(1);
    const bad = await eu(qty);
    let ok = 0, soldOut = 0;
    for (let i = 0; i < 200; i++) {
      (await eu(1)).value?.soldOut ? soldOut++ : ok++;
      await w.clock.sleep(20);
    }
    const a = (await w.client.audit())!;
    print(`2. order({ qty: ${label} }) on the eu copy`, { answer: bad, next200EuOrders: { ok, soldOut }, unitsLeftInLeaderPool: a.pool });
  });
}

// 3. A handler that throws after its tokens were taken.
await world(Orders, {}, async (w) => {
  await w.client.reset({ units: 100 });
  for (let i = 0; i < 10; i++) await w.client.call("us-east", "order", { qty: 3, explode: true });
  const a = (await w.client.audit())!;
  print("3. ten orders of 3 whose handler throws", { minted: a.minted, held: held(a), sold: lattice.sum(a.state.sold), consistent: a.consistent });
});

// 4. An exclusive op that mutates its state, as a Durable Object method would; and one that mints, then throws.
const Habit = defineElastic<{ n: number }, {}>({
  name: "Habit",
  state: () => ({ n: 0 }),
  join: (a, b) => ((a.n = Math.max(a.n, b.n)), a),
  read: { get: (s) => s.n },
  exclusive: {
    bump: (s) => { s.n++; return { result: s.n }; },
    mintThenThrow: (_s, _a, ctx) => { ctx.mint(10); throw new Error("no"); },
  },
  escrow: { total: () => 0, ops: {} },
});
await world(Habit, {}, async (w) => {
  await w.client.reset({});
  let last: any;
  for (let i = 0; i < 5; i++) last = await w.client.call("us-east", "bump", {});
  await w.client.call("us-east", "mintThenThrow", {});
  await w.clock.sleep(200);
  const minted = (await w.client.audit())!.minted;
  w.crash((await w.client.topology(true))!.leader.name, 0);
  await w.clock.sleep(1000);
  const after: any = await w.client.call("us-east", "get", {});
  print("4. exclusive op mutates `s` and returns no delta", { acknowledged: last, afterLeaderRestart: after.value, mintedByAnOpThatThrew: minted });
});

// 5. Keys that exist on Object.prototype.
await world(SwarmBoard, {}, async (w) => {
  await w.client.reset(swarmParams);
  const acks = [];
  for (const agent of ["constructor", "toString", "ann"]) acks.push((await w.client.call("us-east", "report", { agent, tokens: 500 })).ok);
  const s = (await w.client.audit())!.state;
  print("5. report() from agents named constructor, toString, ann", { acks, stored: s.tokens });
});

// 6. A client retry of an op whose reply was lost.
{
  let lose = 1;
  await world(TicketSale, { fault: (m) => (m.method === "op" && lose-- > 0 ? "reply" : null) }, async (w) => {
    await w.client.reset({ tickets: 10 });
    const first = await w.client.call("us-east", "buy", { userId: "ann" });
    const retry = await w.client.call("us-east", "buy", { userId: "ann" });
    print("6. ann buys once and retries once", { first, retry, annsTickets: Object.values((await w.client.audit())!.state.sales) });
  });
  lose = 1;
  await world(TicketSale, { fault: (m) => (m.method === "op" && lose-- > 0 ? "reply" : null) }, async (w) => {
    await w.client.reset({ tickets: 10 });
    const first = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k", first: true });
    const retry = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" });
    print("6b. the same with a key", { first, retry, annsTickets: Object.values((await w.client.audit())!.state.sales) });
  });
}

// 7. The obvious unit test of a wrong merge passes: a cold object has no copies.
const Bad = defineElastic<{ n: number }, {}>({
  name: "Bad",
  state: () => ({ n: 0 }),
  join: (a, b) => ((a.n = Math.max(a.n, b.n)), a),
  read: { get: (s) => s.n },
  merge: { like: (s) => ({ n: s.n + 1 }) },
});
await world(Bad, {}, async (w) => {
  await w.client.reset({});
  for (const r of REGIONS) await w.client.call(r, "like", {});
  const unit = (await w.client.call("eu", "get", {}) as any).value;
  await warm(w, "get", REGIONS);
  const base = (await w.client.audit())!.state.n;
  const acks = await Promise.all(Array.from({ length: 500 }, (_, i) => w.client.call(REGIONS[i % 5]!, "like", {})));
  await w.clock.sleep(3000);
  print("7. {n: s.n + 1} declared merge", { unitTest: `5 likes from 5 regions -> ${unit}`, underLoad: `${acks.filter((a) => a.ok).length} acknowledged -> ${(await w.client.audit())!.state.n - base}` });
});

// 8. What the checker cannot see: two merges that break each other, and a rule inside an escrow op.
const Skew = defineElastic<{ a: Record<string, true>; b: Record<string, true>; owner: Record<string, true> }, {}>({
  name: "Skew",
  state: () => ({ a: {}, b: {}, owner: {} }),
  join: (x, y) => (lattice.union(x.a, y.a), lattice.union(x.b, y.b), lattice.union(x.owner, y.owner), x),
  merge: {
    // Intended rule: a and b are never both set.
    setA: (s) => ({ a: (Object.keys(s.b).length ? {} : { x: true }) as Record<string, true>, b: {}, owner: {} }),
    setB: (s) => ({ a: {}, b: (Object.keys(s.a).length ? {} : { x: true }) as Record<string, true>, owner: {} }),
  },
  escrow: {
    total: () => 100,
    ops: {
      // Intended rule: one per user.
      bookOnce: { apply: (s, a: { user: string }, _t, ctx) => (s.owner[a.user] ? { result: "already booked", delta: { a: {}, b: {}, owner: {} } } : { result: "booked", delta: { a: {}, b: {}, owner: { [a.user]: true, [`${ctx.replica}`]: true } } }), exhausted: () => null },
    },
  },
});
{
  const r = classify(Skew, {}, { setA: () => ({}), setB: () => ({}), bookOnce: () => ({ user: "ann" }) });
  print("8. checker verdicts on rules that break under concurrency", { join: r.join.ok, ops: r.ops.map((o) => `${o.op}: declared ${o.declared}, suggested ${o.suggested} (${o.why})`) });
}

// 9. A new state field, deployed over stored state; and a rolling deploy.
type V2 = { n: Record<string, number>; hearts: Record<string, number> };
const V1 = defineElastic<{ n: Record<string, number> }, {}>({
  name: "Post", state: () => ({ n: {} }), join: (a, b) => (lattice.maxMap(a.n, b.n), a),
  read: { get: (s) => lattice.sum(s.n) },
  merge: { like: (s, _a, ctx) => ({ n: { [ctx.replica]: (s.n[ctx.replica] ?? 0) + 1 } }) },
});
const V2def = defineElastic<V2, {}>({
  name: "Post", state: () => ({ n: {}, hearts: {} }),
  join: (a, b) => (lattice.maxMap(a.n, b.n), lattice.maxMap(a.hearts, b.hearts), a),
  read: { get: (s) => lattice.sum(s.n), hearts: (s) => lattice.sum(s.hearts) },
  merge: {
    like: (s, _a, ctx) => ({ n: { [ctx.replica]: (s.n[ctx.replica] ?? 0) + 1 }, hearts: {} }),
    heart: (s, _a, ctx) => ({ n: {}, hearts: { [ctx.replica]: (s.hearts[ctx.replica] ?? 0) + 1 } }),
  },
});
/** V2 with an author careful enough to tolerate the missing field. */
const V2careful: ElasticDef = defineElastic<V2, {}>({
  ...V2def,
  join: (a, b) => (lattice.maxMap(a.n, b.n), lattice.maxMap((a.hearts ??= {}), b.hearts ?? {}), a),
  read: { ...V2def.read, hearts: (s) => lattice.sum(s.hearts ?? {}) },
  merge: { ...V2def.merge, heart: (s, _a, ctx) => ({ n: {}, hearts: { [ctx.replica]: (s.hearts?.[ctx.replica] ?? 0) + 1 } }) },
});
await world(V1, {}, async (w) => {
  await w.client.reset({});
  await w.client.call("us-east", "like", {});
  (w as any).def = V2def;
  (w.client as any).deps.def = V2def;
  w.crash((await w.client.topology(true))!.leader.name, 0); // the deploy restarts the object
  await w.clock.sleep(1000);
  print("9a. add field `hearts`, redeploy", { get: await w.client.call("us-east", "get", {}), heart: await w.client.call("us-east", "heart", {}) });
});
await world(V1, {}, async (w) => {
  await w.client.reset({});
  await warm(w, "get", ["eu", "asia"]);
  (w as any).def = V2careful; // from here on new or restarted nodes run V2; the leader still runs V1
  (w.client as any).deps.def = V2careful;
  w.crash((await copyIn(w, "eu"))!, 0);
  await w.clock.sleep(500);
  const acks = [];
  for (let i = 0; i < 5; i++) acks.push((await w.client.call("eu", "heart", {})).ok);
  await w.clock.sleep(500);
  await w.client.moveLeader("us-west"); // the V1 leader hands its state to a V2 leader
  await w.clock.sleep(1000);
  const a = (await w.client.audit())!;
  print("9b. rolling deploy, careful V2: eu copy on V2 first, then the leader", { acks, heartsAfterwards: lattice.sum(a.state.hearts ?? {}), consistent: a.consistent });
});

// 10. Many instances: only by faking the definition's name.
{
  const w = new SimWorld(TicketSale, { seed: 1 });
  await w.run(async () => {
    const other = Object.create(w.client, { deps: { value: { ...(w.client as any).deps, def: { ...TicketSale, name: "TicketSale-42" } } }, topo: { value: null, writable: true }, fetchedAt: { value: -Infinity, writable: true } });
    await w.client.reset({ tickets: 1 });
    await other.reset({ tickets: 2 });
    print("10. second object of one definition", { directories: [...w.nodes.keys()].filter((n) => n.includes("/dir/")) });
  });
}
