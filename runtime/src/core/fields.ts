/**
 * Typed fields: what the state of an elastic object is made of.
 *
 * Each kind of field brings its own join, its own delta, and handles. A method
 * gets one handle per field, and the handle offers only what is safe where the
 * method runs. Nobody writes a `join`, a delta or a replica id.
 *
 * One naming rule runs through every handle:
 *   value() / get()   exact, and offered only where it can be exact
 *   peek...()         may miss recent writes made elsewhere
 *
 * How each kind is stored. Leaves (the `[...]` tuples and the records in a
 * log) are replaced and never changed, so two states may share them. Maps are
 * never shared.
 *
 *   quantity  { "+w": units put by writer w, "-w": units taken by w }   max per key
 *   counter   { w: [adds, total] }                                      most adds wins
 *   max       [] or [n]                                                 highest wins
 *   set       { "s<text>" or "n<number>": 1 }                           union
 *   log       { "w#i": record, "#w": how many w has written,            union, max;
 *               "##w": how many of w's oldest are dropped }              dropped ones stay away
 *   register  [] or [revision, value]                                   highest revision wins
 *   table     { key: [revision, row] or [revision] if deleted }         highest revision wins
 *   each      { key: field }                                            joined per key
 *
 * A writer is one copy or leader. It alone writes its slot, and it sends the
 * new total, never "+1", so a delta that arrives twice counts once.
 *
 * `compact` rewrites a state into a shorter one that says the same: the slots
 * of writers that are finished become one slot, "~", and markers of deleted
 * rows go. The result must REPLACE the old state everywhere, never be joined
 * with it. `Leader.compact` says why that is safe.
 */
import { ElasticError } from "./errors.js";
import { type Range, type Till, size } from "./escrow.js";
import { lattice } from "./define.js";
import { detach, readonly } from "./guard.js";

// ---- where a method runs, and so what it may do ------------------------------

/**
 * read       any copy, no writes
 * merge      any copy, commuting writes only
 * exclusive  the leader; sees all exclusive writes, other writes with a lag
 * exact      the leader, after collecting everyone's writes (`sees: "acknowledged"`)
 * settled    outside the object: a snapshot from `audit()` or the test kit
 */
export type Where = "read" | "merge" | "exclusive" | "exact" | "settled";

declare const handles: unique symbol;
declare const nestable: unique symbol;
/** A field definition. `H` maps each place a method can run to the handle it gets there. */
export interface Field<H extends Record<Where, unknown> = any, Nests extends boolean = boolean> {
  /** E.g. "counter" or "each(max)". Stored with the state. */
  readonly kind: string;
  readonly [handles]: H;
  readonly [nestable]: Nests;
}
type HandleOf<F, W extends Where> = F extends Field<infer H> ? H[W] : never;
export type Shape = Record<string, Field>;
/** What a method gets as its first argument. */
export type View<S extends Shape, W extends Where> = { readonly [K in keyof S]: HandleOf<S[K], W> };

/** The usual pattern: everyone peeks, `Ops` commute, and only "exact" has value(). */
interface Peek<T> {
  /** What this node knows. May miss recent writes made elsewhere. */
  peek(): T;
}
interface Exact<T> {
  value(): T;
}
type Mergeable<T, Ops, Look = unknown, Nests extends boolean = true> = Field<
  {
    read: Peek<T> & Look;
    merge: Peek<T> & Look & Ops;
    exclusive: Peek<T> & Look & Ops;
    exact: Peek<T> & Look & Ops & Exact<T>;
    settled: Exact<T>;
  },
  Nests
>;

// ---- how a handle reaches the state ------------------------------------------

/** One run of one method. */
export interface Run {
  readonly where: Where;
  /** Id of the node: the name of its slots. */
  readonly writer: string;
  readonly till: Till | null;
  /** Cleared when the method returns, so that a handle kept for later cannot write. */
  live: boolean;
}

/** One field in one run: the stored state, and what the run has written so far. */
interface Slot {
  /** For messages: "TicketSale.sales". */
  readonly path: string;
  /** Name of the top-level field. */
  readonly field: string;
  readonly run: Run;
  /** Stored value. Never written to. */
  readonly base: any;
  /** What this run wrote, or undefined. */
  own(): any;
  /** The same, created on the first write. */
  draft(): any;
}

export interface Kind extends Field {
  readonly empty: () => any;
  /** May change `into`, and returns the result. */
  readonly join: (into: any, from: any) => any;
  readonly open: (slot: Slot) => any;
  readonly compact?: (state: any, finished: (writer: string) => boolean, tally: Tally) => any;
  readonly nests: boolean;
  /** quantity only. */
  readonly typicalTake?: number;
}

/** What a compaction found: entries in all, and how many of them it removed. */
export interface Tally {
  entries: number;
  removed: number;
}
/** The writer that stands for all finished ones. Real names contain a "/", or are "create". */
const PAST = "~";
/** `finished` is asked about real writers only. */
const over = (w: string, finished: (writer: string) => boolean) => w !== PAST && finished(w);

const WRITERS: Where[] = ["merge", "exclusive", "exact"];
const LEADER: Where[] = ["exclusive", "exact"];
const EXACT: Where[] = ["exact", "settled"];

/** The types say the same at compile time. This is for plain JavaScript, casts, and handles that outlive their method. */
function guard(s: Slot, op: string, places: Where[]): void {
  if (!s.run.live) throw new ElasticError("threw", `${s.path}.${op}() was called after the method returned`);
  if (places.includes(s.run.where)) return;
  const why = places === EXACT ? `is exact, so it needs a method with \`sees: "acknowledged"\`; use peek()` : places === LEADER ? "works only in an exclusive method" : "does not work in a read";
  throw new ElasticError("threw", `${s.path}.${op}() ${why}`);
}

function finite(n: unknown, what: string): number {
  if (typeof n === "number" && Number.isFinite(n)) return n;
  throw new ElasticError("bad_argument", `${what} takes a finite number, got ${typeof n === "number" ? n : typeof n}`);
}

function text(k: unknown, what: string): string {
  if (typeof k === "string") return k;
  throw new ElasticError("bad_argument", `${what}: a key must be a string, got ${typeof k}`);
}

const make = <F extends Field>(k: Omit<Kind, keyof Field> & { kind: string }): F => Object.freeze(k) as unknown as F;

function highest(into: Record<string, number>, from: Record<string, number>) {
  return lattice.maxMap(into, from);
}

// ---- quantity ------------------------------------------------------------------

/** Units taken by one call. A serial is never handed out twice, not even after a put. */
export interface Taken {
  readonly count: number;
  /** The lowest-placed serial. For `take(1)`: the ticket number. */
  readonly first: number;
  serials(): Iterable<number>;
}

interface QuantityOps {
  /**
   * Take `n` units, or null if the object does not have `n` free. The runtime
   * looks at other copies first (and then runs the method again), so null is
   * the whole object's answer, except that a copy repeats a null for up to
   * `escrow.exhaustedBackoffMs` (100 ms), also if units were added meanwhile.
   * `n` is a whole number from 1 to 1,000,000;
   * anything else fails the call and nothing has happened.
   */
  take(n: number): Taken | null;
  /**
   * Add `n` units (0 is allowed): stock arriving, a refund, an unused
   * reservation. They can be taken as soon as the leader knows of them: at
   * once after an exclusive method, after the next gossip after a merge. Not
   * by the method that put them.
   */
  put(n: number): void;
}

const taken = (rs: Range[]): Taken => ({
  count: size(rs),
  first: rs[0]![0],
  *serials() {
    for (const [lo, hi] of rs) for (let t = lo; t < hi; t++) yield t;
  },
});

/** A total that never goes below zero: stock, budget, seats, quota. `peek()` is what is left. */
export function quantity(opts: { /** Usual size of one take. Sizes the shares that copies hold. */ typicalTake?: number } = {}): Mergeable<number, QuantityOps, unknown, false> {
  const { typicalTake } = opts;
  if (typicalTake !== undefined && !(Number.isSafeInteger(typicalTake) && typicalTake > 0)) throw new Error("quantity: typicalTake must be a positive whole number");
  return make({
    kind: "quantity",
    nests: false,
    typicalTake,
    empty: () => ({}),
    join: highest,
    compact(state, finished, tally) {
      const out: Record<string, number> = {};
      for (const k in state) {
        tally.entries++;
        const gone = over(k.slice(1), finished);
        const to = gone ? k[0] + PAST : k;
        if (gone) tally.removed++;
        out[to] = (out[to] ?? 0) + state[k];
      }
      return out;
    },
    open(s) {
      const pool = s.field;
      const total = (k: string): number => s.own()?.[k] ?? s.base[k] ?? 0;
      const add = (k: string, n: number) => {
        const to = total(k) + n;
        s.draft()[k] = to;
      };
      const left = () => {
        let sum = 0;
        for (const k in s.base) if (k !== `+${s.run.writer}` && k !== `-${s.run.writer}`) sum += k[0] === "+" ? s.base[k] : -s.base[k];
        // A copy can hear of a take before it hears of the put.
        return Math.max(0, sum + total(`+${s.run.writer}`) - total(`-${s.run.writer}`));
      };
      return {
        peek: left,
        value: () => (guard(s, "value", EXACT), left()),
        take(n: number) {
          guard(s, "take", WRITERS);
          const got = s.run.till!.take(pool, n, `${s.path}.take()`);
          if (!got) return null;
          add(`-${s.run.writer}`, n);
          return taken(got);
        },
        put(n: number) {
          guard(s, "put", WRITERS);
          s.run.till!.put(pool, n, `${s.path}.put()`);
          if (n) add(`+${s.run.writer}`, n);
        },
      };
    },
  });
}

/** What a stored quantity says was ever put in and taken out. */
export function putAndTaken(state: Record<string, number>): { put: number; taken: number } {
  const out = { put: 0, taken: 0 };
  for (const k in state) out[k[0] === "+" ? "put" : "taken"] += state[k]!;
  return out;
}

// ---- counter, max ----------------------------------------------------------------

/** A sum. Negative amounts are fine; it has no floor. Use whole numbers for money. */
export function counter(): Mergeable<number, { add(n: number): void }> {
  return make({
    kind: "counter",
    nests: true,
    empty: () => ({}),
    join(into, from) {
      for (const w in from) if (!(into[w]?.[0] >= from[w][0])) into[w] = from[w];
      return into;
    },
    compact(state, finished, tally) {
      const out: Record<string, [number, number]> = {};
      for (const w in state) {
        tally.entries++;
        const gone = over(w, finished);
        const to = gone ? PAST : w;
        if (gone) tally.removed++;
        const [n, total] = out[to] ?? [0, 0];
        out[to] = [n + state[w][0], total + state[w][1]];
      }
      return out;
    },
    open(s) {
      const sum = () => {
        const mine = s.own()?.[s.run.writer];
        let n = mine ? mine[1] : 0;
        for (const w in s.base) if (!mine || w !== s.run.writer) n += s.base[w][1];
        return n;
      };
      return {
        peek: sum,
        value: () => (guard(s, "value", EXACT), sum()),
        add(n: number) {
          guard(s, "add", WRITERS);
          finite(n, `${s.path}.add()`);
          const w = s.run.writer;
          const [k, total] = s.own()?.[w] ?? s.base[w] ?? [0, 0];
          s.draft()[w] = [k + 1, finite(total + n, `the total of ${s.path}`)];
        },
      };
    },
  });
}

/** The highest value ever raised to, and never below `floor`. Safe to repeat. */
export function max(floor = 0): Mergeable<number, { raise(n: number): void }> {
  floor = finite(floor, "max()") + 0;
  const top = (a: number[] | undefined, b: number[] | undefined) => Math.max(floor, a?.[0] ?? floor, b?.[0] ?? floor);
  return make({
    kind: "max",
    nests: true,
    empty: () => [],
    join: (into, from) => (from.length && !(into[0] >= from[0]) ? from : into),
    open(s) {
      const own = () => s.own() as number[] | undefined;
      return {
        peek: () => top(s.base, own()),
        value: () => (guard(s, "value", EXACT), top(s.base, own())),
        raise(n: number) {
          guard(s, "raise", WRITERS);
          finite(n, `${s.path}.raise()`);
          if (n > top(s.base, own())) s.draft()[0] = n + 0; // -0 + 0 is 0: two zeros would make copies differ
        },
      };
    },
  });
}

// ---- set, log --------------------------------------------------------------------

interface SetLook<T> {
  peekHas(v: T): boolean;
  peekSize(): number;
}

const member = (v: unknown, what: string): string => {
  if (typeof v === "string") return `s${v}`;
  if (typeof v === "number") return `n${finite(v, what)}`;
  throw new ElasticError("bad_argument", `${what} takes a string or a number, got ${typeof v}`);
};

/** Grow-only set. Safe to repeat. */
export function set<T extends string | number>(): Mergeable<ReadonlySet<T>, { add(v: T): void }, SetLook<T>> {
  return make({
    kind: "set",
    nests: true,
    empty: () => ({}),
    join: (into, from) => lattice.union(into, from),
    open(s) {
      const all = () => {
        const out = new Set<string | number>();
        for (const m of [s.base, s.own()]) for (const k in m) out.add(k[0] === "s" ? k.slice(1) : Number(k.slice(1)));
        return out;
      };
      return {
        peek: all,
        value: () => (guard(s, "value", EXACT), all()),
        peekHas: (v: T) => {
          const k = member(v, `${s.path}.peekHas()`);
          return k in s.base || k in (s.own() ?? {});
        },
        peekSize: () => {
          let n = Object.keys(s.base).length;
          for (const k in s.own()) if (!(k in s.base)) n++;
          return n;
        },
        add(v: T) {
          guard(s, "add", WRITERS);
          const k = member(v, `${s.path}.add()`);
          if (!(k in s.base)) s.draft()[k] = 1;
        },
      };
    },
  });
}

interface LogLook<T> extends Peek<readonly Readonly<T>[]> {
  peekSize(): number;
}
interface LogOps<T> {
  append(v: T): void;
}
interface LogDrop<T> {
  /**
   * Forget old records. The records that each copy has appended are looked at
   * from the oldest on, and dropped until `test` says no; those after that one
   * stay, whatever `test` would say. So it suits a condition that older records
   * meet first, such as an expiry time. Returns how many were dropped. Records
   * that have not reached the leader stay.
   */
  dropWhile(test: (v: Readonly<T>) => boolean): number;
}

const recordAt = (k: string): [writer: string, i: number] => {
  const at = k.lastIndexOf("#");
  return [k.slice(0, at), Number(k.slice(at + 1))];
};

/** Records, each kept exactly once. The order across copies is not defined. */
export function log<T>(): Field<
  {
    read: LogLook<T>;
    merge: LogLook<T> & LogOps<T>;
    exclusive: LogLook<T> & LogOps<T> & LogDrop<T>;
    exact: LogLook<T> & LogOps<T> & LogDrop<T> & Exact<readonly Readonly<T>[]>;
    settled: Exact<readonly Readonly<T>[]>;
  },
  true
> {
  return make({
    kind: "log",
    nests: true,
    empty: () => ({}),
    join(into, from) {
      // Counts of dropped records first: they decide which records stay.
      for (const k in from) {
        if (!k.startsWith("##") || into[k] >= from[k]) continue;
        const [w, old] = [k.slice(2), into[k] ?? 0];
        into[k] = from[k];
        const has = Object.keys(into);
        if (from[k] - old < has.length) for (let i = old + 1; i <= from[k]; i++) delete into[`${w}#${i}`];
        else for (const r of has) if (r[0] !== "#" && recordAt(r)[0] === w && recordAt(r)[1] <= from[k]) delete into[r];
      }
      for (const k in from) {
        if (k in into && !(k[0] === "#" && from[k] > into[k])) continue;
        if (k[0] !== "#") {
          const [w, i] = recordAt(k);
          if (i <= (into[`##${w}`] ?? 0)) continue;
        }
        into[k] = from[k];
      }
      return into;
    },
    compact(state, finished, tally) {
      const out: Record<string, unknown> = {};
      for (const k in state) {
        tally.entries++;
        const w = k.replace(/^##?/, "");
        // Counts are needed as long as there are records. A finished writer whose records are all dropped can go.
        if (k[0] === "#" && over(w, finished) && state[`#${w}`] === state[`##${w}`]) tally.removed++;
        else out[k] = state[k];
      }
      return out;
    },
    open(s) {
      const get = (k: string): number => s.own()?.[k] ?? s.base[k] ?? 0;
      const all = () => {
        const out: T[] = [];
        // What was dropped before this run is not in `base` any more.
        const dropping = Object.keys(s.own() ?? {}).some((k) => k.startsWith("##"));
        const dropped = (k: string) => recordAt(k)[1] <= get(`##${recordAt(k)[0]}`);
        for (const m of [s.base, s.own()]) for (const k in m) if (k[0] !== "#" && !(dropping && dropped(k))) out.push(readonly(m[k]));
        return out;
      };
      const written = () => get(`#${s.run.writer}`);
      const writers = () => {
        const out = new Set<string>();
        for (const m of [s.base, s.own()]) for (const k in m) if (k[0] === "#" && k[1] !== "#") out.add(k.slice(1));
        return out;
      };
      return {
        peek: all,
        value: () => (guard(s, "value", EXACT), all()),
        peekSize: () => {
          let n = 0;
          for (const w of writers()) n += get(`#${w}`) - get(`##${w}`);
          return n;
        },
        dropWhile(test: (v: T) => boolean) {
          guard(s, "dropWhile", LEADER);
          let n = 0;
          for (const w of writers()) {
            const [from, to] = [get(`##${w}`), get(`#${w}`)];
            let i = from;
            while (i < to && test(readonly(s.own()?.[`${w}#${i + 1}`] ?? s.base[`${w}#${i + 1}`]))) i++;
            if (i === from) continue;
            s.draft()[`##${w}`] = i;
            n += i - from;
          }
          return n;
        },
        append(v: T) {
          guard(s, "append", WRITERS);
          const i = written() + 1;
          const d = s.draft();
          d[`#${s.run.writer}`] = i;
          d[`${s.run.writer}#${i}`] = v;
        },
      };
    },
  });
}

// ---- register, table ---------------------------------------------------------------

/** Revisions are given out by the one leader, in order, so two values never share one. */
const latest = (into: any, from: any) => (from.length && !(into?.[0] >= from[0]) ? from : into);

/** What is stored is read-only. To change a row, `set` a changed copy: `{ ...row, done: true }`. */
type Row<T> = Readonly<T>;

interface Settable<T> {
  set(v: T): void;
}

/** One value that only exclusive methods write. A merge can look, and has no `set`. */
export function register<T>(initial: T): Field<{ read: Peek<Row<T>>; merge: Peek<Row<T>>; exclusive: Exact<Row<T>> & Settable<T>; exact: Exact<Row<T>> & Settable<T>; settled: Exact<Row<T>> }, false> {
  initial = detach(initial); // refuses what state cannot hold, and later changes to the original do not matter
  return make({
    kind: "register",
    nests: false,
    empty: () => [],
    join: latest,
    open(s) {
      const now = () => {
        const r = s.own() ?? s.base;
        return readonly(r.length ? r[1] : initial);
      };
      return {
        peek: now,
        value: () => (guard(s, "value", [...LEADER, "settled"]), now()),
        set(v: T) {
          guard(s, "set", LEADER);
          const rev = (s.base[0] ?? 0) + 1;
          const d = s.draft();
          [d[0], d[1]] = [rev, v];
        },
      };
    },
  });
}

interface PeekRows<T> {
  peek(key: string): Row<T> | undefined;
  peekEntries(): Iterable<readonly [string, Row<T>]>;
}
interface ReadRows<T> {
  get(key: string): Row<T> | undefined;
  entries(): Iterable<readonly [string, Row<T>]>;
}
interface Rows<T> extends ReadRows<T> {
  set(key: string, row: T): void;
  delete(key: string): void;
}

/** Keyed rows that only exclusive methods write. A deleted key keeps a small marker, so that old deltas cannot bring it back. */
export function table<T>(): Field<{ read: PeekRows<T>; merge: PeekRows<T>; exclusive: Rows<T>; exact: Rows<T>; settled: ReadRows<T> }, false> {
  return make({
    kind: "table",
    nests: false,
    empty: () => ({}),
    join(into, from) {
      for (const k in from) {
        const had = lattice.get<any>(into, k);
        if (!(had?.[0] >= from[k][0])) lattice.put(into, k, from[k]);
      }
      return into;
    },
    compact(state, _finished, tally) {
      const out = {};
      for (const k in state) {
        tally.entries++;
        if (state[k].length > 1) lattice.put(out, k, state[k]);
        else tally.removed++;
      }
      return out;
    },
    open(s) {
      const cell = (k: string): any[] | undefined => {
        const own = s.own();
        return (own && lattice.get<any[]>(own, k)) ?? lattice.get<any[]>(s.base, k);
      };
      const row = (k: string): T | undefined => {
        const c = cell(k);
        return c && c.length > 1 ? readonly(c[1]) : undefined;
      };
      const rows = function* (): Iterable<readonly [string, T]> {
        for (const k in s.base) {
          const c = cell(k)!;
          if (c.length > 1) yield [k, readonly(c[1])] as const;
        }
        const own = s.own();
        for (const k in own) if (!Object.hasOwn(s.base, k) && own[k].length > 1) yield [k, readonly(own[k][1])] as const;
      };
      const write = (op: string, key: string, rest: unknown[]) => {
        guard(s, op, LEADER);
        text(key, `${s.path}.${op}()`);
        lattice.put(s.draft(), key, [(lattice.get<any[]>(s.base, key)?.[0] ?? 0) + 1, ...rest]);
      };
      const here: Where[] = [...LEADER, "settled"];
      return {
        peek: row,
        peekEntries: rows,
        get: (k: string) => (guard(s, "get", here), row(k)),
        entries: () => (guard(s, "entries", here), rows()),
        set: (k: string, v: T) => write("set", k, [v]),
        delete: (k: string) => {
          if (cell(k)) write("delete", k, []);
          else guard(s, "delete", LEADER);
        },
      };
    },
  });
}

// ---- each ----------------------------------------------------------------------------

interface Family<H> {
  /** The field stored under `key`, empty if nobody has written to it. */
  at(key: string): H;
}
interface PeekFamily<H> extends Family<H> {
  peekEntries(): Iterable<readonly [string, H]>;
}
interface ExactFamily<H> extends Family<H> {
  entries(): Iterable<readonly [string, H]>;
}

/** One mergeable field per key, created by its first write. Nests. Not for `quantity`, `register` or `table`. */
export function each<H extends Record<Where, unknown>>(
  field: Field<H, true>,
): Field<{ read: PeekFamily<H["read"]>; merge: PeekFamily<H["merge"]>; exclusive: PeekFamily<H["exclusive"]>; exact: PeekFamily<H["exact"]> & ExactFamily<H["exact"]>; settled: ExactFamily<H["settled"]> }, true> {
  const inner = field as unknown as Kind;
  if (!inner?.nests) throw new Error(`each(${inner?.kind}): only counter, max, set, log and each can be nested`);
  return make({
    kind: `each(${inner.kind})`,
    nests: true,
    empty: () => ({}),
    join(into, from) {
      for (const k in from) lattice.put(into, k, inner.join(lattice.get<any>(into, k) ?? inner.empty(), from[k]));
      return into;
    },
    compact(state, finished, tally) {
      const out = {};
      for (const k in state) {
        if (!inner.compact) tally.entries++;
        lattice.put(out, k, inner.compact ? inner.compact(state[k], finished, tally) : state[k]);
      }
      return out;
    },
    open(s) {
      const known = new Map<string, unknown>();
      const at = (key: string) => {
        text(key, `${s.path}.at()`);
        let h = known.get(key);
        if (!h) {
          h = inner.open({
            path: `${s.path}[${JSON.stringify(key)}]`,
            field: s.field,
            run: s.run,
            base: lattice.get<any>(s.base, key) ?? inner.empty(),
            own: () => {
              const own = s.own();
              return own && lattice.get<any>(own, key);
            },
            draft: () => {
              const d = s.draft();
              if (!Object.hasOwn(d, key)) lattice.put(d, key, inner.empty());
              return d[key];
            },
          });
          known.set(key, h);
        }
        return h;
      };
      const all = function* () {
        for (const k in s.base) yield [k, at(k)] as const;
        for (const k in s.own()) if (!Object.hasOwn(s.base, k)) yield [k, at(k)] as const;
      };
      return { at, peekEntries: all, entries: () => (guard(s, "entries", EXACT), all()) };
    },
  });
}
