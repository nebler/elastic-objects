/**
 * Everything at once: keys, create / destroy / create again, a rolling deploy
 * through three versions with short rollbacks (half of the seeds on typed
 * fields, half on hand-written joins), crashes, lost, late and repeated
 * messages, late answers, leader moves, sell-outs, naps, compactions at any
 * moment, dropped log records, removed fields and a full key table. `SEEDS=200 FROM=1 npx vitest run
 * --project sim test/stress` runs more; a failure names its seed.
 */
import { describe, expect, it } from "vitest";
import type { ElasticClient } from "../src/core/client.js";
import { type ElasticDef, defineCore, lattice } from "../src/core/define.js";
import { settled, defineElastic } from "../src/core/elastic.js";
import { counter, each, log, quantity, register, set } from "../src/core/fields.js";
import { Leader } from "../src/core/leader.js";
import { type Outcome, names } from "../src/core/node.js";
import { SimWorld } from "../src/core/sim.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];

/** Every run of an op leaves its own mark, `runs[id][replica@time]`, so a second run shows. */
type Runs = Record<string, Record<string, true>>;
interface S1 { n: number; runs: Runs; tickets: Runs }
interface S2 extends S1 { notes: Record<string, true> }
interface S3 { n: number; log: Runs; sold: Runs; notes: Record<string, true> }

const joinRuns = (a: Runs, b: Runs) => {
  for (const k of Object.keys(b)) lattice.union(lattice.child(a, k), b[k]!);
};
/** The same object with its fields under other names. */
const define = (o: { version: number; runs: string; tickets: string; notes: boolean; migrate?: (old: any, from: number) => any }): ElasticDef => {
  const mark = (id: string, c: any) => ({ [o.runs]: { [id]: { [`${c.replica}@${c.now}`]: true } } });
  return defineCore<any, { tickets: number }>({
    name: "Stress",
    version: o.version,
    migrate: o.migrate,
    state: () => ({ n: 0, [o.runs]: {}, [o.tickets]: {}, ...(o.notes && { notes: {} }) }),
    join(a, b) {
      a.n = Math.max(a.n, b.n);
      joinRuns(a[o.runs], b[o.runs]);
      joinRuns(a[o.tickets], b[o.tickets]);
      if (o.notes) lattice.union(a.notes, b.notes);
      return a;
    },
    read: { size: (s) => Object.keys(s[o.runs]).length },
    merge: { note: (_s, a, c) => ({ ...mark(a.id, c), ...(o.notes && { notes: { [a.id]: true } }) }) },
    exclusive: {
      count: (s, a, c) => ({ result: s.n + 1, delta: { n: s.n + 1, ...mark(a.id, c) } }),
      mint: (_s, a, c) => (c.mint(a.n), { result: a.n, delta: mark(a.id, c) }),
    },
    escrow: {
      total: (p) => p.tickets,
      ops: {
        buy: {
          take: (a) => a.qty,
          apply(_s, a, tokens, c) {
            if (a.bad) throw new Error("bad order");
            return { result: { tokens }, delta: { ...mark(a.id, c), [o.tickets]: Object.fromEntries(tokens.map((t) => [t, { [a.id]: true }])) } };
          },
          exhausted: () => ({ soldOut: true }),
        },
      },
    },
  });
};
const V1 = define({ version: 1, runs: "runs", tickets: "tickets", notes: false });
const V2 = define({ version: 1, runs: "runs", tickets: "tickets", notes: true });
const V3 = define({
  version: 2,
  runs: "log",
  tickets: "sold",
  notes: true,
  migrate: ({ runs, tickets, ...rest }) => ({ ...rest, ...(runs && { log: runs }), ...(tickets && { sold: tickets }) }),
});

/**
 * The same three versions made of typed fields, so with generated joins and migration, and a second quantity in every order.
 * Every run also adds one to `hits` and one record to `feed`; `trim` drops records and adds their number to `trimmed`.
 * The third version removes a counter and a quantity.
 */
/** Numbers every run of a typed method, in whatever version. */
let run = 0;
const typed = <M extends boolean, N extends boolean>(o: { version: number; moved: M; notes: N }) => {
  const [runs, tickets] = o.moved ? ["log", "sold"] : ["runs", "tickets"];
  return defineElastic({
    name: "Stress",
    version: o.version,
    renamed: o.moved ? { log: "runs", sold: "tickets" } : {},
    removed: o.moved ? ["legacy", "scrap"] : [],
    state: { n: register(0), units: quantity(), cents: quantity({ typicalTake: 3 }), hits: counter(), feed: log<number>(), trimmed: counter(), ...(!o.moved && { legacy: counter(), scrap: quantity() }), [runs!]: each(set<string>()), [tickets!]: each(set<string>()), ...(o.notes && { notes: set<string>() }) } as any,
    create: (s: any, p: { tickets: number }) => (s.units.put(p.tickets), s.cents.put(3 * p.tickets), o.moved || s.scrap.put(40)),
    methods: ({ read, merge, exclusive }) => {
      const mark = (s: any, id: string) => {
        s[runs!].at(id).add(`run ${++run}`);
        s.hits.add(1);
        s.feed.append(run);
        if (o.moved) return;
        s.legacy.add(1);
        if (run % 3 === 0) s.scrap.put(2);
        if (run % 5 === 0) s.scrap.take(1);
      };
      return {
        size: read((s: any) => [...s[runs!].peekEntries()].length),
        note: merge((s: any, a: any) => (mark(s, a.id), o.notes && s.notes.add(a.id), null)),
        count: exclusive((s: any, a: any) => (mark(s, a.id), s.n.set(s.n.value() + 1), { result: s.n.value() })),
        // Another version forgets other records.
        trim: exclusive((s: any, a: any) => {
          const n = s.feed.dropWhile((x: number) => x % (o.moved ? 7 : 11) !== 0);
          return mark(s, a.id), s.trimmed.add(n), { n };
        }),
        exact: exclusive({ sees: "acknowledged" }, (s: any, a: any) => {
          const seen = { runs: s.hits.value(), records: s.feed.value().length + s.trimmed.value() };
          return mark(s, a.id), seen;
        }),
        mint: exclusive((s: any, a: any) => (mark(s, a.id), s.units.put(a.n), s.cents.put(3 * a.n), { result: a.n })),
        buy: merge((s: any, a: any) => {
          const got = s.units.take(a.qty);
          if (!got) return { soldOut: true };
          if (!s.cents.take(3 * a.qty)) throw new Error("no cents"); // they are on their way to a copy: undo the units too
          if (a.bad) throw new Error("bad order");
          mark(s, a.id);
          for (const t of got.serials()) s[tickets!].at(String(t)).add(a.id);
          return { tokens: [...got.serials()] };
        }),
      };
    },
  });
};
const TYPED = [typed({ version: 1, moved: false, notes: false }), typed({ version: 1, moved: false, notes: true }), typed({ version: 2, moved: true, notes: true })];
const FAMILIES = [
  { versions: [V1, V2, V3], pool: "units", ops: ["note", "buy", "buy", "count", "mint", "size"], look: (state: any, v: number) => ({ n: state.n, runs: (v === 2 ? state.log : state.runs) as Runs, sold: (v === 2 ? state.sold : state.tickets) as Runs }) },
  {
    versions: TYPED.map((t) => t.core),
    pool: "units",
    ops: ["note", "buy", "buy", "count", "mint", "size", "trim", "exact"],
    look(state: any, v: number) {
      const s: any = settled(TYPED[v]!, state);
      const runs = (f: any): Runs => Object.fromEntries([...f.entries()].map(([k, x]: any) => [k, Object.fromEntries([...x.value()].map((m) => [m, true]))]));
      const out = { n: s.n.value(), runs: runs(v === 2 ? s.log : s.runs), sold: runs(v === 2 ? s.sold : s.tickets) };
      expect(s.hits.value(), "runs counted").toBe(Object.keys(out.runs).length);
      expect(s.feed.value().length + s.trimmed.value(), "records kept and dropped").toBe(s.hits.value());
      expect(new Set(s.feed.value()).size, "records kept twice").toBe(s.feed.value().length);
      expect(s.cents.value(), "cents left").toBe(3 * s.units.value());
      return out;
    },
  },
];

const NOTHING = { acked: 0, lives: 0, soldOut: 0, unknown: 0, replayed: 0, full: 0, silent: 0, compacted: 0, idle: 0 };
interface Acked { id: string; op: string; value: any; keyed: boolean }

async function stress(seed: number) {
  run = 0; // so that a seed does the same alone and after others
  const { versions: VERSIONS, look, pool, ops } = FAMILIES[(seed >> 1) & 1]!;
  /** Room for few keys, so that the table is full most of the time. Then a caller may repeat a key for a short time only. */
  const tight = seed % 5 < 2;
  let calm = false;
  const rate = (p: number) => !calm && w.rand() < p;
  const w: SimWorld = new SimWorld(VERSIONS[0]!, {
    seed,
    latency: { scale: [0.3, 1, 2][seed % 3] },
    config: {
      gossipMs: [20, 50, 100][seed % 3],
      retireAfterMs: 1500,
      leaderCooldownMs: 1500,
      spawnOpsPerSec: 5,
      sleepAfterMs: 500,
      escrow: { minChunk: 1 + (seed % 5), leaseMs: seed % 2 ? 0 : 3000 },
      ...(tight && { opTimeoutMs: 6000, keys: { max: 60 } }),
    },
    clockErrorMs: (n) => ((n.length * 7919 + seed) % 5) * 1000,
    fault: () => (rate(0.02) ? (w.rand() < 0.5 ? "request" : "reply") : null),
  });
  const inner = w.net.call.bind(w.net) as any;
  const internal = new Set(["stop", "gossip", "borrow", "release", "seek", "report", "retire", "init", "prepare", "activate", "setTopology", "create"]);
  (w.net as any).call = (from: string, to: string, method: string, args: any) => {
    // Late: the caller has given up, but the message is still on its way.
    if (rate(0.01)) {
      const msg = structuredClone(args);
      void w.clock.sleep(w.rand() * 5000).then(() => inner(from, to, method, msg)).catch(() => {});
      return w.clock.sleep(w.rand() * 200).then(() => Promise.reject(new Error("sim: gave up")));
    }
    if (internal.has(method) && rate(0.02)) {
      const msg = structuredClone(args);
      void w.clock.sleep(w.rand() * 3000).then(() => inner(from, to, method, msg)).catch(() => {});
    }
    const answer = inner(from, to, method, args);
    // A slow answer: what it says may be out of date when it arrives.
    return internal.has(method) && rate(method === "report" ? 0.2 : 0.02) ? answer.then((r: unknown) => w.clock.sleep(w.rand() * 2500).then(() => r)) : answer;
  };

  const label = `seed ${seed}`;
  const acked = new Map<number, Acked[]>(); // by epoch
  const notRun: string[] = [];
  let deployed = 0;
  let ids = 0;
  let stop = false;
  let over = false;
  /** Destroyed epochs: when `destroy` returned, and the nodes that it could not reach. */
  const sealed = new Map<number, { at: number; silent: string[]; known: string[] }>();
  const broken: string[] = []; // looked at later, because `until` repeats what throws
  /** Silent nodes may go on; so may a copy that a silent leader started unseen. */
  const mayAnswer = (node: string, sent: number) => {
    const s = sealed.get(names.parse(node).epoch);
    if (!s || sent <= s.at || s.silent.includes(node) || (!s.known.includes(node) && s.silent.some((n) => n.includes("/leader/")))) return;
    broken.push(`${node} answered after destroy (silent: ${s.silent})`);
  };
  const destroy = async () => {
    const old = w.router({ def: VERSIONS[deployed]! }); // it keeps the route it has now
    await old.topology(true);
    const t = await router().topology(true);
    const epoch = t?.epoch;
    // Sometimes nodes are down just now, and for longer than `destroy` waits.
    if (w.rand() < 0.4) for (const n of [...w.nodes.keys()]) if (!n.includes("/dir/") && names.parse(n).epoch === epoch && w.rand() < 0.4) w.crash(n, w.rand() * 40_000);
    const { destroyed, silent } = await router().destroy();
    if (destroyed && epoch !== undefined) sealed.set(epoch, { at: w.clock.now(), silent, known: t!.copies.map((c) => c.name) });
    if (silent.length) stats.silent++;
    for (const region of REGIONS) {
      const sent = w.clock.now();
      const o = await old.call(region, "note", { id: `late${ids++}` }, { timeoutMs: 1000 });
      if (o.ok) mayAnswer(o.served, sent);
    }
  };
  const stats = { ...NOTHING };
  const routers: ElasticClient[] = VERSIONS.map((def) => w.router({ def }));
  const router = () => (w.rand() < 0.05 ? w.router({ def: VERSIONS[deployed]! }) : routers[Math.floor(w.rand() * (deployed + 1))]!);
  const user = async () => {
    while (!stop) {
      const id = `i${ids++}`;
      const op = ops[Math.floor(w.rand() ** 1.3 * ops.length)]!;
      const began = w.clock.now();
      const args = { id, qty: 1 + Math.floor(w.rand() ** 4 * 6), n: 2, bad: w.rand() < 0.03 };
      const key = w.rand() < 0.5 ? `k${id}` : undefined;
      let first = w.rand() < 0.6;
      let answer: string | undefined;
      let ran = false;
      for (let tries = key ? 6 : 1, again = w.rand() < 0.3; tries > 0; tries--) {
        const sent = w.clock.now();
        const before = op === "exact" ? new Map([...acked].map(([e, a]) => [e, a.filter((x) => !x.value?.soldOut).length])) : undefined;
        const o: Outcome = await router().call(REGIONS[Math.floor(w.rand() * w.rand() * 5)]!, op, args, { key, first, timeoutMs: w.rand() < 0.1 ? 100 : 3000 });
        first = false;
        if (o.ok) {
          if (op === "size") break;
          ran = true;
          const epoch = names.parse(o.served).epoch;
          mayAnswer(o.served, sent);
          const now = JSON.stringify([epoch, o.value]);
          if (before && !o.replayed) {
            const { runs, records } = o.value as { runs: number; records: number };
            expect(records, `${label}: records and runs that ${id} saw`).toBe(runs);
            expect(runs, `${label}: ${id} missed a run acknowledged before`).toBeGreaterThanOrEqual(before.get(epoch) ?? 0);
          }
          // A key means something within one life of the object only.
          if (answer && JSON.parse(answer)[0] === epoch) expect(now, `${label}: the answer to ${id} changed`).toBe(answer);
          if (!answer) {
            stats.acked++;
            if ((o.value as any)?.soldOut) stats.soldOut++;
            if (!acked.has(epoch)) acked.set(epoch, []);
            acked.get(epoch)!.push({ id, op, value: o.value, keyed: key !== undefined });
          }
          answer ??= now;
          if (o.replayed) stats.replayed++;
          if (!again) break;
          again = false;
        } else {
          if (o.ran === "unknown") (ran = true), stats.unknown++;
          if (o.code === "overloaded" && o.detail?.includes("idempotency key")) stats.full++;
          if (!key || !o.retryable) break;
        }
        if (tight && w.clock.now() - began > 3000) break;
        await w.clock.sleep(w.rand() * 300);
      }
      if (!ran && op !== "size") notRun.push(id);
      await w.clock.sleep(w.rand() * 100);
    }
  };

  const crashes = async () => {
    while (!over) {
      await w.clock.sleep(200 + w.rand() * 800);
      if (calm) continue;
      const all = [...w.nodes.keys()];
      const name = all[Math.floor(w.rand() * all.length)]!;
      w.crash(name, w.rand() < 0.5 ? 0 : w.rand() * 400);
      if (w.rand() < 0.3) void routers[deployed]!.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).catch(() => {});
    }
  };
  /** The leader may compact at any moment, with the lock that its own control loop takes. */
  const compactions = async () => {
    while (!over) {
      await w.clock.sleep(w.rand() * 500);
      for (const n of w.nodes.values()) {
        const l = n as any;
        if (n instanceof Leader && l.booted && l.active && !calm) stats.compacted += await Promise.race([l.locked(async () => (l.active && !l.movedTo && !l.retired && !l.gate ? l.compact(1) : 0)), w.clock.sleep(300).then(() => 0)]);
      }
    }
  };
  /** At most one live leader per epoch, whenever we look. */
  const watch = async () => {
    while (!over) {
      await w.clock.sleep(7);
      expect(w.nodes.has(""), `${label}: a message to nobody`).toBe(false);
      const live = new Map<number, string>();
      for (const [name, n] of w.nodes) {
        const l = n as any;
        if (!(n instanceof Leader) || !l.booted || !l.active || l.movedTo || l.retired || l.gate) continue;
        const e = names.parse(name).epoch;
        expect(live.get(e), `${label}: two leaders in epoch ${e}, the other is ${name}`).toBeUndefined();
        live.set(e, name);
      }
    }
  };
  const codeOf = (name: string) => VERSIONS.indexOf((w.nodes.get(name) as any).deps.def);
  const deploy = async (all: boolean) => {
    for (;;) {
      const old = [...w.nodes.keys()].filter((n) => codeOf(n) < deployed);
      if (!old.length) return;
      const name = old[Math.floor(w.rand() * old.length)]!;
      w.upgrade(name, VERSIONS[deployed]!, all ? 0 : w.rand() * 200);
      if (!all && w.rand() < 0.2) {
        await w.clock.sleep(w.rand() * 500); // rolled back for a moment
        if (w.nodes.has(name)) w.upgrade(name, VERSIONS[deployed - 1]!, 0);
      }
      if (!all) await w.clock.sleep(100 + w.rand() * 300);
    }
  };
  const until = async (f: () => Promise<unknown>) => {
    for (let k = 0; k < 100; k++) {
      try {
        return await f();
      } catch {
        await w.clock.sleep(200);
      }
    }
    throw new Error(`${label}: ${f} never succeeded`);
  };

  await w.run(async () => {
    const background = [crashes(), watch(), compactions()];
    for (let life = 0; life < 5; life++) {
      stats.lives++;
      stop = false;
      calm = false;
      const tickets = w.rand() < 0.5 ? 60 : 3000;
      await Promise.all([1, 2].map(() => until(() => router().create({ tickets })))); // two racing creators
      const users = Array.from({ length: 15 }, user);
      if (life > 0 && deployed < 2) {
        deployed++;
        w.def = VERSIONS[deployed]!;
        for (const [n] of w.nodes) if (!(w as any).code.has(n)) (w as any).code.set(n, VERSIONS[deployed - 1]);
        await w.clock.sleep(500);
        await deploy(false);
      }
      await w.clock.sleep(2000);
      if (w.rand() < 0.4) {
        // Destroyed under load, and made again at once by somebody else.
        const d = until(destroy);
        await w.clock.sleep(w.rand() * 300);
        await Promise.all([d, until(() => router().create({ tickets }))]);
        await w.clock.sleep(1500);
      }
      stop = true;
      await Promise.all(users);
      if (w.rand() < 0.5) {
        await w.clock.sleep(9000); // copies retire, the leader falls asleep
        stop = false;
        const woken = Array.from({ length: 5 }, user);
        await w.clock.sleep(500);
        stop = true;
        await Promise.all(woken);
      }
      calm = true;
      await deploy(true);
      await w.clock.sleep(9000);
      if (w.rand() < 0.3) {
        // Nobody calls: no node may run a timer or write.
        await w.clock.sleep(45_000); // longer than any node is down
        const before = [w.ticks, w.storage.rows];
        await w.clock.sleep(10_000);
        expect([w.ticks, w.storage.rows], `${label}: an idle object works`).toEqual(before);
        stats.idle++;
      }

      const c = routers[deployed]!;
      await until(() => c.create({ tickets })); // a late `destroy` may have hit
      let audit = (await until(() => c.audit())) as any;
      expect(audit.problems, `${label}, life ${life}`).toEqual([]);
      expect(audit.missing, `${label}, life ${life}`).toEqual([]);
      if (deployed === 2 && audit.pools.scrap) expect([audit.pools.scrap.pool, Object.values(audit.pools.scrap.shares).filter(Boolean)], `${label}: units of a removed quantity`).toEqual([0, []]);
      let seen;
      try {
        seen = look(audit.state, deployed);
      } catch (e) {
        throw new Error(`${label}, life ${life}: ${(e as Error).message}`);
      }
      const { n, runs, sold } = seen;
      const epoch = (await c.topology(true))!.epoch;
      const mine = acked.get(epoch) ?? [];
      for (const [id, r] of Object.entries(runs)) expect(Object.keys(r).length, `${label}: ${id} ran ${Object.keys(r)}`).toBe(1);
      for (const [t, r] of Object.entries(sold)) expect(Object.keys(r).length, `${label}: ticket ${t} sold to ${Object.keys(r)}`).toBe(1);
      for (const id of notRun) expect(runs[id], `${label}: ${id} was said not to have run`).toBeUndefined();
      const counts = new Set<number>();
      let bought = 0;
      for (const a of mine) {
        if (a.value?.soldOut) {
          expect(runs[a.id], `${label}: ${a.id} was sold out`).toBeUndefined();
          continue;
        }
        expect(runs[a.id], `${label}, life ${life}: acknowledged ${a.op} ${a.id} is gone`).toBeDefined();
        if (a.op === "buy") {
          for (const t of a.value.tokens) expect(sold[t], `${label}: ticket ${t} of ${a.id}`).toEqual({ [a.id]: true });
          bought += a.value.tokens.length;
        }
        if (a.op === "count") {
          expect(counts.has(a.value.result), `${label}: count ${a.value.result} given twice`).toBe(false);
          counts.add(a.value.result);
        }
      }
      expect(Object.keys(sold).length, label).toBe(audit.pools[pool].spent);
      expect(audit.pools[pool].spent, label).toBeGreaterThanOrEqual(bought);
      expect(n, label).toBeGreaterThanOrEqual(counts.size);
      // Every copy ends up with the leader's state.
      for (const [name, node] of w.nodes) {
        const x = node as any;
        if (names.parse(name).role !== "copy" || names.parse(name).epoch !== epoch || !x.ready || x.retired) continue;
        expect(Object.keys(x.state[deployed === 2 ? "log" : "runs"]).length, `${label}: ${name} converged`).toBe(Object.keys(runs).length);
        if (x.state.hits) expect((settled(TYPED[deployed]!, x.state) as any).hits.value(), `${label}: ${name} counts the same`).toBe(Object.keys(runs).length);
      }
      if (life < 4) await until(destroy);
    }
    expect(broken, label).toEqual([]);
    over = true;
    await Promise.all(background);
  }, 1e9);
  return stats;
}

describe("stress", () => {
  it("every feature at once keeps every promise", async () => {
    const from = Number(process.env.FROM ?? 1);
    const total = { ...NOTHING };
    const failed: string[] = [];
    for (let seed = from; seed < from + Number(process.env.SEEDS ?? 6); seed++) {
      try {
        const s = await stress(seed);
        for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += s[k];
      } catch (e) {
        failed.push(`seed ${seed}: ${String((e as Error).message).slice(0, 300)}`);
        if (!process.env.KEEP_GOING) throw e;
      }
    }
    if (process.env.KEEP_GOING) console.log(JSON.stringify(total), failed);
    expect(failed).toEqual([]);
    // The run must have met what it is about.
    expect(total.acked).toBeGreaterThan(1000);
    for (const k of ["soldOut", "unknown", "replayed", "full", "compacted", "idle"] as const) expect(total[k], k).toBeGreaterThan(0);
  });
});
