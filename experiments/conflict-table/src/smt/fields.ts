/**
 * The runtime's fields for a solver. Written once, for every object.
 *
 * A state is a record of terms. A method returns one delta per field that it
 * may have written. `join` says what two copies agree on after they parted at
 * `from`: copy A is at `a` after the deltas `da`, copy B at `b` after `db`, and
 * A's side is joined first. It mirrors runtime/src/core/fields.ts.
 */
import { init } from "z3-solver";

/**
 * The solver runs in its own thread, and z3-solver frees terms whenever
 * JavaScript's garbage collector finds them unused, also in the middle of a
 * question. With that on, we saw one crash in its memory and one wrong answer
 * about plain numbers. We could not make either happen again on demand, so the
 * cause is a guess. Nothing is freed here; GC=1 turns it back on. src/solve.ts
 * also asks everything twice.
 */
const Real = globalThis.FinalizationRegistry;
if (!process.env.GC) globalThis.FinalizationRegistry = class { register() {} unregister() { return false; } } as unknown as typeof Real;
export const api: any = await init();
export const Z: any = api.Context("main");
globalThis.FinalizationRegistry = Real;
export type T = any;

export const num = (n: number | T): T => (typeof n === "number" ? Z.Int.val(n) : n);
export const and = (...xs: T[]): T => (xs.length ? Z.And(...xs) : Z.Bool.val(true));
export const or = (...xs: T[]): T => (xs.length ? Z.Or(...xs) : Z.Bool.val(false));
export const not = (x: T): T => Z.Not(x);
export const ite = (c: T, a: T | number, b: T | number): T => Z.If(c, num(a), num(b));
export const yes = Z.Bool.val(true);
export const no = Z.Bool.val(false);

export interface FieldEnc {
  fresh(name: string): any;
  apply(v: any, d: any): any;
  join(from: any, a: any, b: any, da: any[], db: any[]): any;
  eq(a: any, b: any): T;
}
/** For everything that only adds up: order does not matter, so apply it all. */
const adds = (f: Omit<FieldEnc, "join">): FieldEnc => ({ ...f, join: (from, _a, _b, da, db) => [...da, ...db].reduce((v, d) => (d === undefined ? v : f.apply(v, d)), from) });

/** v: free units. d: { take, put }. */
export const quantity = adds({ fresh: (n) => Z.Int.const(n), apply: (v, d) => v.sub(d.take).add(d.put), eq: (a, b) => a.eq(b) });
/** v: a sum. d: a number. */
export const counter = adds({ fresh: (n) => Z.Int.const(n), apply: (v, d) => v.add(d), eq: (a, b) => a.eq(b) });
const ints = () => Z.Array.K(Z.Int.sort(), Z.Int.val(0));
export const emptyInts = ints;
/** each(counter()). d: { on, key, n }. */
export const counters = adds({ fresh: (n) => Z.Array.const(n, Z.Int.sort(), Z.Int.sort()), apply: (v, d) => Z.If(d.on, v.store(d.key, v.select(d.key).add(d.n)), v), eq: (a, b) => a.eq(b) });
/** each(max()). d: { on, key, n }. */
export const maxes = adds({ fresh: (n) => Z.Array.const(n, Z.Int.sort(), Z.Int.sort()), apply: (v, d) => Z.If(and(d.on, d.n.gt(v.select(d.key))), v.store(d.key, d.n), v), eq: (a, b) => a.eq(b) });
/** A set, as members. d: { on, key }. */
export const members = adds({ fresh: (n) => Z.Array.const(n, Z.Int.sort(), Z.Bool.sort()), apply: (v, d) => Z.If(d.on, v.store(d.key, yes), v), eq: (a, b) => a.eq(b) });

/** Planted mistake: see src/check.ts. */
export const tie = { last: false };
/** register: v { rev, v: terms }, d { on, v: terms }. The higher revision wins, and in a tie what was there first. */
export const register = (sorts: (() => any)[]): FieldEnc => ({
  fresh: (n) => ({ rev: Z.Int.const(`${n}.rev`), v: sorts.map((s, i) => Z.Const(`${n}.${i}`, s())) }),
  apply: (r, d) => ({ rev: ite(d.on, r.rev.add(1), r.rev), v: r.v.map((x: T, i: number) => Z.If(d.on, d.v[i], x)) }),
  join: (_from, a, b) => {
    const keep = tie.last ? a.rev.gt(b.rev) : a.rev.ge(b.rev);
    return { rev: ite(keep, a.rev, b.rev), v: a.v.map((x: T, i: number) => Z.If(keep, x, b.v[i])) };
  },
  eq: (a, b) => and(...a.v.map((x: T, i: number) => x.eq(b.v[i]))),
});
/** table with a fixed list of rows: one register each. d: one register delta per row. */
export const rows = (n: number, sorts: (() => any)[]): FieldEnc => {
  const one = register(sorts);
  const each = <R>(f: (i: number) => R) => Array.from({ length: n }, (_, i) => f(i));
  return {
    fresh: (name) => each((i) => one.fresh(`${name}[${i}]`)),
    apply: (v, d) => each((i) => one.apply(v[i], d[i])),
    join: (from, a, b, da, db) => each((i) => one.join(from[i], a[i], b[i], da, db)),
    eq: (a, b) => and(...each((i) => one.eq(a[i], b[i]))),
  };
};
export const int = () => Z.Int.sort();
export const bool = () => Z.Bool.sort();
export const map = () => Z.Array.sort(Z.Int.sort(), Z.Int.sort());

export interface Env {
  /** Units that a take can find now, per quantity. */
  pool: Record<string, T>;
  /** The first unit that this call gets, if it gets one. */
  serial: T;
  now: T;
}
export interface Out {
  d: Record<string, any>;
  /** What the caller hears, as terms. */
  answer: T[];
}
export interface MethodEnc {
  args: string[];
  /** What the runtime or the caller's type already refuses. */
  given?: (a: Record<string, T>) => T;
  run(s: Record<string, any>, a: Record<string, T>, env: Env): Out;
}
export interface ObjectEnc {
  name: string;
  fields: Record<string, FieldEnc>;
  /** Names of the quantities. */
  pools: string[];
  /** The object's rule. */
  rule(s: Record<string, any>): T;
  /** What else is true of every state that can be reached. Trusted, and tested on random runs only. */
  shape(s: Record<string, any>): T;
  methods: Record<string, MethodEnc>;
  /** The serial is one that nobody has. */
  unused?: (s: Record<string, any>, serial: T) => T;
}
