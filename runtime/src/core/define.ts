/**
 * The programmer-facing API: `defineElastic({...})`.
 *
 * All state is a join-semilattice value: `join(a, b)` must be commutative,
 * associative and idempotent. Methods are sorted into four classes:
 *
 *  - read:      `(state, args, ctx) => result`. Runs on the nearest copy.
 *  - merge:     `(state, args, ctx) => delta`. Runs on any copy; the delta is
 *               joined locally and gossiped. Must commute with everything.
 *  - exclusive: `(state, args, ctx) => { result, delta? }`. Runs on the single
 *               leader in a total order. The *decision* needs that order; the
 *               state change is still expressed as a lattice delta.
 *  - escrow:    an exclusive op made local. The object holds a pool of
 *               numbered tokens (tickets, units of stock, quota). Each copy is
 *               granted a share of tokens by the leader and spends them
 *               without asking anyone, so "never oversell" holds by
 *               construction (demarcation protocol / escrow transactions).
 *
 * State handed to a method is read-only, and a method that throws changes
 * nothing.
 */
import { put, raw } from "./guard.js";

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

export interface ExclusiveCtx extends Ctx {
  /** Position of this op in the leader's total order. */
  seq: number;
  /** Add `n` new tokens (a whole number, 0 allowed) to the escrow pool, e.g. release more tickets. */
  mint(n: number): void;
}

export type ReadFn<S> = (s: S, args: any, ctx: ReadCtx) => unknown;
export type MergeFn<S> = (s: S, args: any, ctx: Ctx) => S;
export type ExclusiveFn<S> = (s: S, args: any, ctx: ExclusiveCtx) => { result: unknown; delta?: S };

export interface EscrowOp<S> {
  /** How many tokens the op consumes (default 1). */
  take?: number | ((args: any) => number);
  /** Called with the tokens it was granted; returns the result and the state delta. */
  apply: (s: S, args: any, tokens: number[], ctx: Ctx) => { result: unknown; delta: S };
  /** Result when the whole object has no tokens left. */
  exhausted: (args: any) => unknown;
}

export interface ElasticSpec<S, P> {
  name: string;
  /**
   * Version of the state's meaning (default 1). Raise it when an existing
   * field or a method's class changes. A node never joins state from a newer
   * version than its own. Adding a top-level field does not need it: fields
   * are compared as well.
   */
  version?: number;
  /** Bring a state or delta written by an older `version` up to date. Missing top-level fields are filled in for you. */
  migrate?: (old: any, fromVersion: number) => S;
  /** The bottom element of the lattice (empty state). List every top-level field: that is how nodes detect a new one. */
  state: () => S;
  /** Initial delta for a fresh object, from the reset parameters. */
  init?: (params: P) => S;
  /**
   * Join `from` into `into` and return it. May mutate `into`; must not keep
   * references to mutable parts of `from`.
   */
  join: (into: S, from: S) => S;
  read?: Record<string, ReadFn<S>>;
  merge?: Record<string, MergeFn<S>>;
  exclusive?: Record<string, ExclusiveFn<S>>;
  /**
   * Exclusive ops that must see merges and escrow ops made on other copies.
   * Before such an op runs, the leader pulls every copy's unsent deltas, so it
   * sees everything acknowledged before the call began. Costs one round trip
   * to the farthest copy per op, and the op fails if a copy is unreachable.
   */
  fresh?: string[];
  escrow?: {
    /** Number of tokens the object starts with, from the reset parameters. */
    total: (params: P) => number;
    ops: Record<string, EscrowOp<S>>;
  };
  /** Numbers for the stats endpoint (e.g. sold, remaining). */
  summary?: (s: S) => Record<string, number>;
}

export type OpClass = "read" | "merge" | "exclusive" | "escrow";

export interface ElasticDef<S = any, P = any> extends ElasticSpec<S, P> {
  /** Which class each method belongs to. */
  classOf(op: string): OpClass | undefined;
}

export function defineElastic<S, P = unknown>(spec: ElasticSpec<S, P>): ElasticDef<S, P> {
  if (!spec.name) throw new Error("an elastic object needs a name");
  if (spec.version !== undefined && !(Number.isSafeInteger(spec.version) && spec.version > 0)) throw new Error(`${spec.name}: version must be a positive whole number`);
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
  add("escrow", spec.escrow?.ops);
  for (const op of spec.fresh ?? []) {
    if (classes.get(op) !== "exclusive") throw new Error(`${spec.name}.${op} is listed in "fresh" but is not exclusive`);
  }
  return { ...spec, classOf: (op) => classes.get(op) };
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
