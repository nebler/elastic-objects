/**
 * The object under stress: one of each kind of field, methods of every class,
 * in three versions, made of typed fields or of hand-written joins.
 *
 * Every run of a method leaves its own mark, "run number:order:time", under
 * the id of the call. So the final state tells the whole history: which calls
 * ran, how often, and for exclusive ones in what order.
 */
import { type ElasticDef, defineCore, lattice } from "../../src/core/define.js";
import { type Elastic, defineElastic, settled } from "../../src/core/elastic.js";
import { counter, each, log, max, quantity, register, set, table } from "../../src/core/fields.js";

export interface Args {
  id: string;
  qty: number;
  amount: number;
  slot: string;
  /** Throws after it has written. */
  bad?: boolean;
  /** Catches what `take` throws and goes on. */
  sly?: boolean;
  /** The method changes this: the caller, the next run and the key must not see it. */
  scratch?: number;
}

/** What one node, or an audit, knows. Fields that the version or the family lacks are left out. */
export interface Look {
  runs: Record<string, string[]>;
  sold: Record<string, string[]>;
  n: number;
  hits?: number;
  amount?: number;
  top?: number;
  votes?: Record<string, number>;
  feed?: number[];
  trimmed?: number;
  units?: number;
  cents?: number;
  claims?: Record<string, { owner: string; times: number }>;
  notes?: string[];
}

/** Numbers all runs, also those that are thrown away. */
let runs = 0;
export const restartRuns = () => void (runs = 0);
/** The number of the last run, anywhere. A mark with a lower number was made before now. */
export const lastRun = () => runs;

const text = (n: number) => (n < 0 ? "down" : `b${n % 3}`);
export const bucket = text;

const typed = (o: { version: number; moved: boolean; notes: boolean }): Elastic => {
  const [log_, sold] = o.moved ? ["log", "sold"] : ["runs", "tickets"];
  return defineElastic({
    name: "Stress",
    version: o.version,
    renamed: o.moved ? { log: "runs", sold: "tickets" } : {},
    removed: o.moved ? ["legacy", "scrap"] : [],
    state: {
      n: register(0),
      units: quantity(),
      cents: quantity({ typicalTake: 3 }),
      hits: counter(),
      amount: counter(),
      top: max(),
      votes: each(counter()),
      feed: log<number>(),
      trimmed: counter(),
      claims: table<{ owner: string; times: number }>(),
      ...(!o.moved && { legacy: counter(), scrap: quantity() }),
      [log_!]: each(set<string>()),
      [sold!]: each(set<string>()),
      ...(o.notes && { notes: set<string>() }),
    } as any,
    create: (s: any, p: { units: number }) => (s.units.put(p.units), s.cents.put(3 * p.units), o.moved || s.scrap.put(40)),
    methods: ({ read, merge, exclusive }) => {
      const mark = (s: any, a: Args, c: { now: number }, n: number | "" = "") => {
        s[log_!].at(a.id).add(`${++runs}:${n}:${c.now}`);
        s.hits.add(1);
        s.amount.add(a.amount);
        s.top.raise(a.amount);
        s.votes.at(text(a.amount)).add(a.qty);
        s.feed.append(runs);
        if (o.moved) return;
        s.legacy.add(1);
        if (runs % 3 === 0) s.scrap.put(2);
        if (runs % 5 === 0) s.scrap.take(1);
      };
      /** Exclusive methods number themselves. */
      const next = (s: any, a: Args, c: any): number => {
        const n = s.n.value() + 1;
        s.n.set(n);
        mark(s, a, c, n);
        return n;
      };
      const take = (s: any, a: Args, serve: (got: any) => unknown) => {
        a.scratch = (a.scratch ?? 0) + 1;
        const [first, second] = a.amount % 2 ? ["units", "cents"] : ["cents", "units"];
        const want = (f: string) => (f === "units" ? a.qty : 3 * a.qty);
        const got: any = {};
        for (const f of [first!, second!]) {
          if (a.sly) {
            try {
              got[f] = s[f].take(want(f));
            } catch {
              return { sly: true };
            }
          } else got[f] = s[f].take(want(f));
          if (got[f]) continue;
          if (f === second) throw new Error(`no ${f}`); // they are on their way to a copy: undo the first take too
          return { soldOut: true };
        }
        const r = serve(got);
        if (a.bad) throw new Error("bad order");
        for (const t of got.units.serials()) s[sold!].at(String(t)).add(a.id);
        return { ...(r as object), tokens: [...got.units.serials()], cents: [...got.cents.serials()], scratch: a.scratch };
      };
      return {
        /** The last run that this node knows of. */
        size: read((s: any) => Math.max(0, ...[...s[log_!].peekEntries()].flatMap(([, x]: any) => [...x.peek()].map((m) => parseInt(m))))),
        look: read((s: any) => look(s, o)),
        note: merge((s: any, a: Args, c) => (mark(s, a, c), o.notes && s.notes.add(a.id), { at: c.now, run: runs, noted: o.notes })),
        buy: merge((s: any, a: Args, c) => take(s, a, () => (mark(s, a, c), { at: c.now, run: runs }))),
        refund: merge((s: any, a: Args, c) => (mark(s, a, c), s.units.put(a.qty), s.cents.put(3 * a.qty), { at: c.now, run: runs })),
        // Units go and others come in the same step.
        swap: merge((s: any, a: Args, c) => {
          const [one, two] = [s.cents.take(1), s.cents.take(1)];
          if (!one) return { soldOut: true };
          if (!two) throw new Error("no cents"); // or the first would be gone
          mark(s, a, c);
          s.cents.put(2);
          return { cents: [one.first, two.first], at: c.now, run: runs };
        }),
        /** Changes its class with the version. */
        turn: o.moved ? exclusive((s: any, a: Args, c) => ({ n: next(s, a, c), at: c.now, run: runs })) : merge((s: any, a: Args, c) => (mark(s, a, c), { at: c.now, run: runs })),
        count: exclusive((s: any, a: Args, c) => ({ n: next(s, a, c), at: c.now, run: runs })),
        mint: exclusive((s: any, a: Args, c) => (s.units.put(a.qty), s.cents.put(3 * a.qty), { n: next(s, a, c), at: c.now, run: runs })),
        grab: exclusive((s: any, a: Args, c) => take(s, a, () => ({ n: next(s, a, c), at: c.now, run: runs }))),
        claim: exclusive((s: any, a: Args, c) => {
          const had = s.claims.get(a.slot);
          if (!had || had.owner === a.id) s.claims.set(a.slot, { owner: a.id, times: a.qty });
          return { n: next(s, a, c), at: c.now, run: runs, owner: had?.owner ?? a.id };
        }),
        free: exclusive((s: any, a: Args, c) => {
          const had = s.claims.get(a.slot);
          s.claims.delete(a.slot);
          return { n: next(s, a, c), at: c.now, run: runs, owner: had?.owner ?? null };
        }),
        // Another version forgets other records.
        trim: exclusive((s: any, a: Args, c) => {
          s.trimmed.add(s.feed.dropWhile((x: number) => x % (o.moved ? 7 : 11) !== 0));
          return { n: next(s, a, c), at: c.now, run: runs };
        }),
        exact: exclusive({ sees: "acknowledged" }, (s: any, a: Args, c) => {
          const seen = look(s, o);
          if (s.units.value() !== seen.units || s.hits.value() !== seen.hits) throw new Error("value() and peek() differ");
          return { n: next(s, a, c), at: c.now, run: runs, seen };
        }),
      };
    },
  }) as Elastic;
};

/** Works with the handles of a method and with those of `settled`: both have `peek` at run time. */
function look(s: any, o: { moved: boolean; notes: boolean }): Look {
  const sets = (f: any) => Object.fromEntries([...f.peekEntries()].map(([k, x]: any) => [k, [...x.peek()] as string[]]));
  return {
    runs: sets(o.moved ? s.log : s.runs),
    sold: sets(o.moved ? s.sold : s.tickets),
    n: s.n.peek(),
    hits: s.hits.peek(),
    amount: s.amount.peek(),
    top: s.top.peek(),
    votes: Object.fromEntries([...s.votes.peekEntries()].map(([k, x]: any) => [k, x.peek()])),
    feed: [...s.feed.peek()] as number[],
    trimmed: s.trimmed.peek(),
    units: s.units.peek(),
    cents: s.cents.peek(),
    claims: Object.fromEntries([...s.claims.peekEntries()].map(([k, x]: any) => [k, { ...x }])),
    ...(o.notes && { notes: [...s.notes.peek()] as string[] }),
  };
}

// ---- the same with hand-written joins ----------------------------------------

type Runs = Record<string, Record<string, true>>;
const joinRuns = (a: Runs, b: Runs) => {
  for (const k of Object.keys(b)) lattice.union(lattice.child(a, k), b[k]!);
};
const byHand = (o: { version: number; runs: string; tickets: string; notes: boolean; migrate?: (old: any, from: number) => any }): ElasticDef => {
  const mark = (a: Args, c: any, n: number | "" = "") => ({ [o.runs]: { [a.id]: { [`${++runs}:${n}:${c.now}`]: true } } });
  const seen = (s: any): Look => {
    const sets = (m: Runs) => Object.fromEntries(Object.keys(m).map((k) => [k, Object.keys(m[k]!)]));
    return { runs: sets(s[o.runs]), sold: sets(s[o.tickets]), n: s.n, ...(o.notes && { notes: Object.keys(s.notes) }) };
  };
  return defineCore<any, { units: number }>({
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
    read: { size: (s) => Math.max(0, ...Object.values(s[o.runs] as Runs).flatMap((x) => Object.keys(x).map((m) => parseInt(m)))), look: (s) => seen(s) },
    merge: { note: (_s, a, c) => ({ ...mark(a, c), ...(o.notes && { notes: { [a.id]: true } }) }) },
    exclusive: {
      // `seq` comes from the leader, `n` from the state: the model finds it if they part.
      count: (s, a, c) => ({ result: null, delta: { n: s.n + 1, ...mark(a, c, c.seq) } }),
      mint: (s, a, c) => (c.mint(a.qty), { result: null, delta: { n: s.n + 1, ...mark(a, c, c.seq) } }),
      exact: (s, a, c) => ({ result: seen(s), delta: { n: s.n + 1, ...mark(a, c, c.seq) } }),
    },
    fresh: ["exact"],
    escrow: {
      total: (p) => p.units,
      ops: {
        buy: {
          take: (a) => a.qty,
          apply(_s, a, tokens, c) {
            if (a.bad) throw new Error("bad order");
            return { result: { tokens, at: c.now, run: runs }, delta: { ...mark(a, c), [o.tickets]: Object.fromEntries(tokens.map((t) => [t, { [a.id]: true }])) } };
          },
          exhausted: () => ({ soldOut: true }),
        },
      },
    },
  });
};

export interface Family {
  versions: ElasticDef[];
  ops: string[];
  look(state: any, version: number): Look;
}

const SHAPES = [{ version: 1, moved: false, notes: false }, { version: 1, moved: false, notes: true }, { version: 2, moved: true, notes: true }];
const TYPED = SHAPES.map(typed);
export const typedFamily: Family = {
  versions: TYPED.map((t) => t.core),
  ops: ["note", "buy", "refund", "swap", "turn", "count", "mint", "grab", "claim", "free", "trim", "exact"],
  look: (state, v) => look(settled(TYPED[v]!, state), SHAPES[v]!),
};
export const handFamily: Family = {
  versions: [
    byHand({ version: 1, runs: "runs", tickets: "tickets", notes: false }),
    byHand({ version: 1, runs: "runs", tickets: "tickets", notes: true }),
    byHand({ version: 2, runs: "log", tickets: "sold", notes: true, migrate: ({ runs, tickets, ...rest }) => ({ ...rest, ...(runs && { log: runs }), ...(tickets && { sold: tickets }) }) }),
  ],
  ops: ["note", "buy", "count", "mint", "exact"],
  look: (s, v) => handFamily.versions[v]!.read("look", s, null, {} as any) as Look,
};

/** Methods that take units, and may find none. */
export const TAKES = new Set(["buy", "grab", "swap"]);
