/** Axis 3: which invariants can escrow keep, which need the leader, which need a transaction across objects? */
import { defineCore, lattice } from "@rt/define.js"; // the engine, not the public API: these objects include mistakes that the typed API refuses
import { save, table } from "./util.js";
import { LimitWorld, REGIONS, UNIFORM, load, pct, r1 } from "./world.js";

const SEEDS = Array.from({ length: 10 }, (_, i) => i + 1);

/** Seats, at most one per user. `buy` checks the local copy (wrong); `book` asks the leader (right). */
export interface Book { rows: Record<string, string> }
export const Booking = defineCore<Book, { seats: number }>({
  name: "Booking",
  state: () => ({ rows: {} }),
  join: (a, b) => (lattice.union(a.rows, b.rows), a),
  read: { n: (s) => Object.keys(s.rows).length },
  escrow: {
    total: (p) => p.seats,
    ops: {
      buy: {
        apply: (s, a: { user: string }, [t]) =>
          Object.values(s.rows).includes(a.user) ? { result: { already: true }, delta: { rows: {} } } : { result: { seat: t }, delta: { rows: { [t!]: a.user } } },
        exhausted: () => ({ soldOut: true }),
      },
    },
  },
  exclusive: {
    book: (s, a: { user: string }, ctx) =>
      Object.values(s.rows).includes(a.user) ? { result: { already: true } } : { result: { seat: `x${ctx.seq}` }, delta: { rows: { [`x${ctx.seq}`]: a.user } } },
  },
});

/** Unique names, and children that must have a parent. */
export interface Names { own: Record<string, string>; dead: Record<string, 1>; kids: Record<string, string> }
const n0 = (): Names => ({ own: {}, dead: {}, kids: {} });
export const Registry = defineCore<Names>({
  name: "Registry",
  state: n0,
  join: (a, b) => {
    for (const k in b.own) if (!(k in a.own) || b.own[k]! < a.own[k]!) a.own[k] = b.own[k]!; // converges: smallest owner wins
    lattice.union(a.dead, b.dead);
    lattice.union(a.kids, b.kids);
    return a;
  },
  read: { has: (s, a: { name: string }) => s.own[a.name] ?? null },
  merge: {
    claimM: (_s, a: { name: string; user: string }) => ({ ...n0(), own: { [a.name]: a.user } }),
    addKidM: (s, a: { id: string; parent: string }) => (s.dead[a.parent] ? n0() : { ...n0(), kids: { [a.id]: a.parent } }),
  },
  exclusive: {
    claimX: (s, a: { name: string; user: string }) => (s.own[a.name] ? { result: false } : { result: true, delta: { ...n0(), own: { [a.name]: a.user } } }),
    addKidX: (s, a: { id: string; parent: string }) => (s.dead[a.parent] ? { result: false } : { result: true, delta: { ...n0(), kids: { [a.id]: a.parent } } }),
    delParent: (s, a: { parent: string }) => (Object.values(s.kids).includes(a.parent) ? { result: false } : { result: true, delta: { ...n0(), dead: { [a.parent]: 1 as const } } }),
  },
});

/** Account balances as per-op ledger entries. */
export interface Bank { log: Record<string, [acct: string, amount: number]> }
const bal = (s: Bank, a: string) => Object.values(s.log).reduce((x, [k, v]) => x + (k === a ? v : 0), 0);
export const Accounts = (name: string) => defineCore<Bank, { open: Record<string, number> }>({
  name,
  state: () => ({ log: {} }),
  init: (p) => ({ log: Object.fromEntries(Object.entries(p.open).map(([k, v]) => [`open-${k}`, [k, v] as [string, number]])) }),
  join: (a, b) => (lattice.union(a.log, b.log), a),
  read: { total: (s) => Object.values(s.log).reduce((x, [, v]) => x + v, 0) },
  merge: { withdrawM: (s, a: { id: string; from: string; n: number }) => (bal(s, a.from) >= a.n ? { log: { [a.id]: [a.from, -a.n] } } : { log: {} }) },
  exclusive: {
    transfer: (s, a: { id: string; from: string; to: string; n: number }) =>
      bal(s, a.from) < a.n ? { result: false } : { result: true, delta: { log: { [`${a.id}-`]: [a.from, -a.n], [`${a.id}+`]: [a.to, a.n] } } },
    debit: (s, a: { id: string; from: string; n: number }) =>
      a.id in s.log ? { result: true } : bal(s, a.from) < a.n ? { result: false } : { result: true, delta: { log: { [a.id]: [a.from, -a.n] } } },
    credit: (s, a: { id: string; to: string; n: number }) => (a.id in s.log ? { result: true } : { result: true, delta: { log: { [a.id]: [a.to, a.n] } } }),
  },
});

/** Exclusive op that decides on a merge-class count. */
export interface Poll { votes: Record<string, number>; closedAt: number }
export const Poll = defineCore<Poll>({
  name: "Poll",
  state: () => ({ votes: {}, closedAt: 0 }),
  join: (a, b) => ((a.closedAt = Math.max(a.closedAt, b.closedAt)), lattice.maxMap(a.votes, b.votes), a),
  read: { n: (s) => lattice.sum(s.votes) },
  merge: { vote: (s, _a, ctx) => (s.closedAt ? { votes: {}, closedAt: 0 } : { closedAt: 0, votes: { [ctx.replica]: (s.votes[ctx.replica] ?? 0) + 1 } }) },
  exclusive: {
    close: (s) => ({ result: lattice.sum(s.votes), delta: { votes: {}, closedAt: 1 } }),
    closeFresh: (s) => ({ result: lattice.sum(s.votes), delta: { votes: {}, closedAt: 1 } }),
  },
  // Runtimes that know `fresh` pull every copy's unsent deltas before this op runs.
  ...({ fresh: ["closeFresh"] } as object),
});

const dupUsers = (rows: Record<string, string>) => Object.values(rows).length - new Set(Object.values(rows)).size;

async function world(def: any, params: any, seed: number, opts = {}) {
  const w = new LimitWorld(def, { seed, ...opts });
  await w.run(async () => {
    await w.client.reset(params);
    const read = Object.keys(def.spec.read)[0]!;
    await load(w, { ms: 2000, rate: 200, weights: UNIFORM, pick: () => ({ op: read, args: { name: "?" } }) });
  });
  return w;
}

/** Each of `n` users clicks in two regions within `gap` ms. */
export async function doubleClick(op: "buy" | "book", seed: number, gap = 50, n = 200) {
  const w = await world(Booking, { seats: 10_000 }, seed);
  return w.run(async () => {
    const lat: number[] = [];
    const tasks: Promise<unknown>[] = [];
    for (let i = 0; i < n; i++) {
      const r = Math.floor(w.rand() * 5);
      const go = async (region: string, d: number) => {
        await w.clock.sleep(d);
        const t = w.clock.now();
        await w.call(region, op, { user: `u${i}` });
        lat.push(w.clock.now() - t);
      };
      tasks.push(go(REGIONS[r]!, 0), go(REGIONS[(r + 1) % 5]!, w.rand() * gap));
      await w.clock.sleep(10);
    }
    await Promise.all(tasks);
    await w.clock.sleep(2000);
    const a = (await w.client.audit())!;
    return { violations: dupUsers(a.state.rows), n, p50: pct(lat, 0.5) };
  });
}

export async function claim(op: "claimM" | "claimX", seed: number, n = 200) {
  const w = await world(Registry, {}, seed);
  return w.run(async () => {
    const lat: number[] = [];
    let violations = 0;
    await Promise.all(
      Array.from({ length: n }, async (_, i) => {
        await w.clock.sleep(i * 10);
        const got = await Promise.all(
          [0, 1].map(async (k) => {
            const r = REGIONS[(i + k) % 5]!;
            const t = w.clock.now();
            // merge version: look first, then claim if free
            if (op === "claimM") {
              const seen = await w.call(r, "has", { name: `n${i}` });
              if (seen.ok && seen.value) return false;
            }
            const o = await w.call(r, op, { name: `n${i}`, user: `u${k}` });
            lat.push(w.clock.now() - t);
            return o.ok && (op === "claimM" || (o.value as any).result === true);
          }),
        );
        if (got[0] && got[1]) violations++;
      }),
    );
    return { violations, n, p50: pct(lat, 0.5) };
  });
}

export async function orphan(kid: "addKidM" | "addKidX", seed: number, n = 200) {
  const w = await world(Registry, {}, seed);
  return w.run(async () => {
    const lat: number[] = [];
    await Promise.all(
      Array.from({ length: n }, async (_, i) => {
        await w.clock.sleep(i * 10);
        const t = w.clock.now();
        const add = w.call(REGIONS[i % 5]!, kid, { id: `k${i}`, parent: `p${i}` }).then(() => lat.push(w.clock.now() - t));
        await w.clock.sleep(w.rand() * 60);
        await w.call(REGIONS[(i + 2) % 5]!, "delParent", { parent: `p${i}` });
        await add;
      }),
    );
    await w.clock.sleep(2000);
    const s = (await w.client.audit())!.state as Names;
    return { violations: Object.values(s.kids).filter((p) => s.dead[p]).length, n, p50: pct(lat, 0.5) };
  });
}

/** Accounts of 100; five regions each withdraw 60 at about the same time. */
export async function overdraft(op: "withdrawM" | "transfer", seed: number, n = 40) {
  const open = Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, 100]));
  const w = await world(Accounts("Bank"), { open: { ...open, sink: 0 } }, seed);
  return w.run(async () => {
    const lat: number[] = [];
    await Promise.all(
      Array.from({ length: n * 2 }, async (_, i) => {
        await w.clock.sleep(Math.floor(i / 2) * 20);
        const t = w.clock.now();
        await w.call(REGIONS[i % 5]!, op, { id: `t${i}`, from: `a${Math.floor(i / 2)}`, to: "sink", n: 60 });
        lat.push(w.clock.now() - t);
      }),
    );
    await w.clock.sleep(2000);
    const s = (await w.client.audit())!.state as Bank;
    return { violations: Object.keys(open).filter((a) => bal(s, a) < 0).length, n, p50: pct(lat, 0.5) };
  });
}

/** Transfer between two *objects*: debit one, credit the other, with `loss` of client replies/requests lost. */
export async function crossObject(mode: "naive" | "retry with id", loss: number, seed: number, n = 200) {
  const rnd = { f: () => 0 };
  const fault = (m: { method: string }) => (m.method === "op" && rnd.f() < loss ? (rnd.f() < 0.5 ? "request" : "reply") : null) as any;
  const A = new LimitWorld(Accounts("AcctA"), { seed, fault });
  const B = new LimitWorld(Accounts("AcctB"), { seed: seed + 100, fault, clock: A.clock });
  return A.run(async () => {
    await A.client.reset({ open: { a: 100_000 } });
    await B.client.reset({ open: { b: 0 } });
    rnd.f = A.rand;
    let inflightSeen = 0;
    let unsure = 0;
    const lat: number[] = [];
    const step = async (w: LimitWorld, op: string, args: any) => {
      for (;;) {
        const o = await w.call("eu", op, args);
        if (o.ok) return (o.value as any).result === true;
        if (mode === "naive") return null;
        await A.clock.sleep(50);
      }
    };
    for (let i = 0; i < n; i++) {
      const t = A.clock.now();
      const d = await step(A, "debit", { id: `t${i}`, from: "a", n: 10 });
      if (d === null) unsure++;
      // Anyone summing both objects now sees money missing.
      const sum = (Object.values(A.leader().state.log as Bank["log"]).concat(Object.values(B.leader().state.log as Bank["log"]))).reduce((x, [, v]) => x + v, 0);
      if (sum !== 100_000) inflightSeen++;
      if (d) if ((await step(B, "credit", { id: `t${i}`, to: "b", n: 10 })) === null) unsure++;
      lat.push(A.clock.now() - t);
    }
    rnd.f = () => 1;
    const a = bal((await A.client.audit())!.state, "a");
    const b = bal((await B.client.audit())!.state, "b");
    return { missing: 100_000 - a - b, inflightSeen, unsure, n, p50: pct(lat, 0.5) };
  });
}

/** Votes acknowledged before `close` was even sent, but missing from the tally it returned. */
export async function closePoll(seed: number, op: "close" | "closeFresh" = "close") {
  const w = await world(Poll, {}, seed);
  return w.run(async () => {
    let acked = 0;
    const votes = load(w, { ms: 3000, rate: 1000, weights: UNIFORM, pick: () => ({ op: "vote" }), sink: (s) => { if (s.out.ok) acked++; } });
    await w.clock.sleep(2000);
    const before = acked;
    const t = w.clock.now();
    const o = await w.call("us-east", op);
    const ms = w.clock.now() - t;
    const tally = (o as any).value.result as number;
    await votes;
    await w.clock.sleep(2000);
    const final = Object.values((await w.client.audit())!.state.votes as Record<string, number>).reduce((a, b) => a + b, 0);
    return { missed: Math.max(0, before - tally), before, late: final - tally, ms };
  });
}

export async function run() {
  const rows: Record<string, unknown>[] = [];
  const add = async (inv: string, how: string, f: (seed: number) => Promise<{ violations: number; n: number; p50: number }>) => {
    const rs = [];
    for (const s of SEEDS) rs.push(await f(s));
    rows.push({ invariant: inv, "how it was coded": how, violations: `${rs.reduce((a, r) => a + r.violations, 0)} / ${rs.reduce((a, r) => a + r.n, 0)}`, "op p50 ms": r1(pct(rs.map((r) => r.p50), 0.5)) });
  };
  await add("one booking per user (two clicks ≤50 ms apart, two regions)", "escrow + check local copy", (s) => doubleClick("buy", s));
  await add("one booking per user", "exclusive", (s) => doubleClick("book", s));
  await add("unique username (two claims at once)", "read, then merge", (s) => claim("claimM", s));
  await add("unique username", "exclusive", (s) => claim("claimX", s));
  await add("child needs a live parent", "merge add, exclusive delete", (s) => orphan("addKidM", s));
  await add("child needs a live parent", "both exclusive", (s) => orphan("addKidX", s));
  await add("each of many balances ≥ 0", "merge, check local copy", (s) => overdraft("withdrawM", s));
  await add("each of many balances ≥ 0; transfer conserves money", "exclusive, both accounts in one object", (s) => overdraft("transfer", s));
  table("Invariants inside one object (10 seeds, simulated)", rows);

  const tx = [];
  for (const [mode, loss] of [["naive", 0], ["naive", 0.02], ["retry with id", 0.02]] as const) {
    const rs = [];
    for (const s of SEEDS.slice(0, 5)) rs.push(await crossObject(mode, loss, s));
    const n = rs.reduce((a, r) => a + r.n, 0);
    tx.push({ mode, "messages lost": `${loss * 100}%`, transfers: n, "transfers' worth of money missing (sum of |missing|/10)": rs.reduce((a, r) => a + Math.abs(r.missing) / 10, 0), "observable half-done": `${r1((100 * rs.reduce((a, r) => a + r.inflightSeen, 0)) / n)}%`, "client unsure": rs.reduce((a, r) => a + r.unsure, 0), "transfer p50 ms": r1(pct(rs.map((r) => r.p50), 0.5)) });
  }
  table("Transfer between two objects", tx);

  const close = [];
  for (const op of ["close", "closeFresh"] as const) {
    const cl: Awaited<ReturnType<typeof closePoll>>[] = [];
    for (const s of SEEDS) cl.push(await closePoll(s, op));
    const avg = (f: (r: (typeof cl)[0]) => number) => cl.reduce((a, r) => a + f(r), 0) / cl.length;
    close.push({ op: op === "close" ? "plain exclusive" : "exclusive, declared `fresh`", "votes acked before close": Math.round(avg((r) => r.before)), "of those, missing from the tally (at least)": r1(avg((r) => r.missed)), "worst run": Math.max(...cl.map((r) => r.missed)), "votes counted after the close": r1(avg((r) => r.late)), "close took ms": Math.round(avg((r) => r.ms)) });
  }
  table("Exclusive op that decides on merge-class state (close a poll at 1,000 votes/s)", close);
  save("a3-invariants", { rows, tx, close });
}
