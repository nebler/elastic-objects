/**
 * What the engine runs: `ElasticDef`, a state that is a join-semilattice plus
 * methods in three classes. Authors do not write one. `defineElastic`
 * (elastic.ts) compiles typed fields and methods into it.
 *
 * `defineCore` builds one from a hand-written `join` and hand-written deltas.
 * It is not exported from the package. The runtime's own tests use it to put
 * the engine in front of objects that the typed API cannot express.
 */
import { MAX_TAKE, type Range, type Till, quantity } from "./escrow.js";
import { put, raw, readonly } from "./guard.js";

export interface Ctx {
  /** Region the op is running in. */
  region: string;
  /** Stable id of the copy running the op. Use it as a G-counter slot. */
  replica: string;
  /** Region the client request came from. */
  origin: string;
  now: number;
  /** Id of the object, "" for the one unnamed object of a definition. */
  id?: string;
  /** The caller's idempotency key, if it sent one. */
  key?: string;
}

export interface ReadCtx extends Ctx {
  /**
   * An upper bound on the age of what this read may miss: every write
   * acknowledged anywhere more than this long ago is visible. It grows while
   * any copy is out of contact.
   */
  stalenessMs: number;
  /** Time since this copy last heard from the leader (0 on the leader). This is what `maxStalenessMs` limits. */
  sinceSyncMs: number;
}

export interface WriteCtx extends Ctx {
  /** Exclusive ops only: position of this op in the leader's total order. */
  seq?: number;
}

export type OpClass = "read" | "merge" | "exclusive";

export interface PoolSpec {
  /** Usual size of one take: the shares that copies hold are multiples of it. */
  typicalTake?: number;
}

export interface ElasticDef<S = any> {
  readonly name: string;
  /**
   * Version of the state's meaning (default 1). A node never joins state from
   * a newer version than its own.
   */
  readonly version?: number;
  /** Bring a state or delta written by an older `version` up to date. Must commute with `join`. */
  readonly migrate?: (old: any, fromVersion: number) => S;
  /** What each top-level field is, e.g. "counter". Nodes that disagree do not join each other's state. */
  readonly kinds?: Record<string, string>;
  /** New field name -> its names in older versions. */
  readonly renamed?: Record<string, readonly string[]>;
  /** Fields of older versions whose content `migrate` drops. If it is not given, nobody checks what `migrate` drops. */
  readonly removed?: readonly string[];
  /** The bottom element of the lattice. Lists every top-level field: that is how nodes detect a new one. */
  state(): S;
  /** Join `from` into `into` and return it. May mutate `into`; keeps no reference to mutable parts of `from`. */
  join(into: S, from: S): S;
  /** The same state in fewer entries. It replaces the old one and must not be joined with it. `finished`: this node will never write again. */
  compact?(state: S, finished: (writer: string) => boolean): { state: S; entries: number; removed: number };
  /** The object's quantities. Each has its own tokens. */
  readonly pools: Record<string, PoolSpec>;
  /** What the state says was ever put into and taken out of each quantity. `audit()` compares it with the books. */
  units?(state: S): Record<string, { put: number; taken: number }>;
  /** First delta of a fresh object; its first units go through `till`. */
  init(params: any, till: Till): S | undefined;
  classOf(op: string): OpClass | undefined;
  /** Exclusive ops before which the leader collects every copy's unsent writes. */
  readonly fresh: ReadonlySet<string>;
  /** `state` is the live state: an implementation must not write to it, nor hand it out writable. */
  read(op: string, state: S, args: any, ctx: ReadCtx): unknown;
  /** Runs a merge or exclusive op. May run several times before one run counts (see `Till`). */
  write(op: string, state: S, args: any, ctx: WriteCtx, till: Till): { result?: unknown; delta?: S };
  /** Numbers for the stats endpoint (e.g. sold, remaining). */
  summary?(s: S): Record<string, number>;
}

// ---- hand-written definitions ------------------------------------------------

export interface ExclusiveCtx extends Ctx {
  seq: number;
  /** Add `n` new tokens (a whole number, 0 allowed) to the pool. */
  mint(n: number): void;
}

export interface EscrowOp<S> {
  /** How many tokens the op consumes (default 1). */
  take?: number | ((args: any) => number);
  apply: (s: S, args: any, tokens: number[], ctx: Ctx) => { result: unknown; delta: S };
  /** Result when the whole object has no tokens left. */
  exhausted: (args: any) => unknown;
}

export interface CoreSpec<S, P> {
  name: string;
  version?: number;
  migrate?: (old: any, fromVersion: number) => S;
  state: () => S;
  init?: (params: P) => S;
  join: (into: S, from: S) => S;
  read?: Record<string, (s: S, args: any, ctx: ReadCtx) => unknown>;
  /** Returns the delta. */
  merge?: Record<string, (s: S, args: any, ctx: Ctx) => S>;
  /** The caller gets `{ result, seq }`. */
  exclusive?: Record<string, (s: S, args: any, ctx: ExclusiveCtx) => { result: unknown; delta?: S }>;
  fresh?: string[];
  escrow?: { total: (params: P) => number; ops: Record<string, EscrowOp<S>> };
  summary?: (s: S) => Record<string, number>;
}

/** The one pool of a hand-written definition. */
export const UNITS = "units";

export const serials = (rs: Range[]) => rs.flatMap(([lo, hi]) => Array.from({ length: hi - lo }, (_, i) => lo + i));

export function checkVersion(name: string, version: number | undefined): void {
  if (version !== undefined && !(Number.isSafeInteger(version) && version > 0)) throw new Error(`${name}: version must be a positive whole number`);
}

export function defineCore<S, P = unknown>(spec: CoreSpec<S, P>): ElasticDef<S> & { spec: CoreSpec<S, P> } {
  if (!spec.name) throw new Error("an elastic object needs a name");
  checkVersion(spec.name, spec.version);
  const classes = new Map<string, OpClass>();
  const add = (cls: OpClass, ops?: Record<string, unknown>) => {
    for (const k of Object.keys(ops ?? {})) {
      if (classes.has(k)) throw new Error(`${spec.name}.${k} is declared twice`);
      classes.set(k, cls);
    }
  };
  add("read", spec.read);
  add("merge", spec.merge);
  add("exclusive", spec.exclusive);
  add("merge", spec.escrow?.ops);
  for (const op of spec.fresh ?? []) {
    if (classes.get(op) !== "exclusive") throw new Error(`${spec.name}.${op} is listed in "fresh" but is not exclusive`);
  }
  const { name, version, migrate, state, join, summary } = spec;
  return {
    spec,
    name,
    version,
    migrate,
    state,
    join,
    summary,
    pools: spec.escrow ? { [UNITS]: {} } : {},
    fresh: new Set(spec.fresh),
    classOf: (op) => classes.get(op),
    init(params, till) {
      if (spec.escrow) till.put(UNITS, spec.escrow.total(params), "the number of units to start with");
      return spec.init?.(params);
    },
    read: (op, s, args, ctx) => spec.read![op]!(readonly(s), args, ctx),
    write(op, live, args, ctx, till) {
      const s = readonly(live);
      if (spec.merge && Object.hasOwn(spec.merge, op)) return { result: null, delta: spec.merge[op]!(s, args, ctx) };
      if (spec.exclusive && Object.hasOwn(spec.exclusive, op)) {
        const seq = ctx.seq!;
        const r = spec.exclusive[op]!(s, args, { ...ctx, seq, mint: (n) => till.put(UNITS, n, "mint") });
        return { result: r && { result: r.result, seq }, delta: r?.delta };
      }
      const e = spec.escrow!.ops[op]!;
      const n = quantity(typeof e.take === "function" ? e.take(args) : (e.take ?? 1), `${op}: the number of units`, 1, MAX_TAKE);
      const got = till.take(UNITS, n);
      return got ? e.apply(s, args, serials(got), ctx) : { result: e.exhausted(args) };
    },
  };
}

/**
 * Lattice helpers for writing `join`. Map keys are often user input, so these
 * look at own keys only and can store any key, `constructor` and `__proto__`
 * included. Use them instead of `k in m`, `m[k] ??= {}` and `m[k] = v`.
 */
export const lattice = {
  /** Pointwise max of two counter maps (G-counter join). Mutates `into`. */
  maxMap(into: Record<string, number>, from: Record<string, number>): Record<string, number> {
    for (const k in from) if (!Object.hasOwn(into, k) || from[k]! > into[k]!) put(into, k, from[k]);
    return into;
  },
  /** Union of two grow-only maps whose values never conflict. Mutates `into`. */
  union<V>(into: Record<string, V>, from: Record<string, V>): Record<string, V> {
    for (const k in from) if (!Object.hasOwn(into, k)) put(into, k, from[k]);
    return into;
  },
  sum(m: Record<string, number>): number {
    let s = 0;
    m = raw(m);
    for (const k in m) s += m[k]!;
    return s;
  },
  /** The value stored under `k`, never an inherited one. */
  get<V>(m: Record<string, V>, k: string): V | undefined {
    return Object.hasOwn(m, k) ? m[k] : undefined;
  },
  /** Store `v` under any key. */
  put<V>(m: Record<string, V>, k: string, v: V): void {
    put(m, k, v);
  },
  /** The nested map stored under `k`, created if missing. */
  child<V extends object>(m: Record<string, V>, k: string): V {
    if (!Object.hasOwn(m, k)) put(m, k, {});
    return m[k]!;
  },
};
