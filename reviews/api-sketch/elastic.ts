/**
 * v2 API sketch: types only, no implementation. See ../api-and-primitive.md.
 *
 * The idea: state is made of typed fields, each with its own merge rule. A
 * method receives handles, and the handles only offer what is safe where that
 * method runs. Nobody writes a `join`, a delta or a replica id.
 *
 * One naming rule runs through every handle:
 *   value() / get()   exact, and offered only where it can be exact
 *   peek()            may miss recent writes made elsewhere
 */

// ---- where a method runs, and so what it may do -----------------------------

/**
 * read       any copy, no writes
 * merge      any copy, commuting writes only
 * exclusive  the leader; sees all exclusive writes, other writes with a lag
 * exact      the leader, after collecting everyone's writes (`sees` below)
 */
type Where = "read" | "merge" | "exclusive" | "exact";

declare const handles: unique symbol;
/** A field definition. `H` maps each place a method can run to the handle it gets there. */
export interface Field<H extends Record<Where, unknown>> {
  readonly kind: string;
  readonly [handles]: H;
}
type HandleOf<F, W extends Where> = F extends Field<infer H> ? H[W] : never;
export type Shape = Record<string, Field<any>>;
export type View<S extends Shape, W extends Where> = { readonly [K in keyof S]: HandleOf<S[K], W> };

/** The usual pattern: everyone peeks, `Ops` commute, and only "exact" has value(). */
interface Peek<T> { peek(): T }
interface Exact<T> { value(): T }
type Mergeable<T, Ops> = Field<{ read: Peek<T>; merge: Peek<T> & Ops; exclusive: Peek<T> & Ops; exact: Peek<T> & Ops & Exact<T> }>;

// ---- fields -------------------------------------------------------------------

/** Units taken by one call. Serials are never handed out twice, not even after a put. */
export interface Taken {
  readonly count: number;
  /** For `take(1)`: the ticket number. */
  readonly first: number;
  serials(): Iterable<number>;
}

interface QuantityOps {
  /**
   * Take `n` units, or null if the object does not have `n` free. The runtime
   * borrows from other copies first, so null is the whole object's answer.
   * `n` must be a positive safe integer; anything else throws and nothing runs.
   */
  take(n: number): Taken | null;
  /** Add `n` units: stock arriving, a refund, an unused reservation. Always commutes. */
  put(n: number): void;
}

/** A total that never goes below zero: stock, budget, seats, quota. Replaces the escrow class. */
export declare function quantity(opts?: { /** Usual size of one take. Sizes the shares copies hold. */ typicalTake?: number }): Mergeable<number, QuantityOps>;
/** A sum. Negative amounts are fine; it has no floor. */
export declare function counter(): Mergeable<number, { add(n: number): void }>;
/** The highest value seen. Safe to repeat. */
export declare function max(): Mergeable<number, { raise(n: number): void }>;
/** Grow-only set. Safe to repeat. */
export declare function set<T extends string | number>(): Mergeable<ReadonlySet<T>, { add(v: T): void }>;
/** Append-only records, each kept exactly once. Order across copies is not defined. */
export declare function log<T>(): Mergeable<readonly T[], { append(v: T): void }>;

/** One value that only exclusive methods write. A merge can look, and has no `set`. */
export declare function register<T>(initial: T): Field<{
  read: Peek<T>;
  merge: Peek<T>;
  exclusive: Exact<T> & { set(v: T): void };
  exact: Exact<T> & { set(v: T): void };
}>;

interface PeekRows<T> { peek(key: string): T | undefined; peekEntries(): Iterable<readonly [string, T]> }
interface Rows<T> {
  get(key: string): T | undefined;
  entries(): Iterable<readonly [string, T]>;
  set(key: string, v: T): void;
  delete(key: string): void;
}
/** Keyed rows that only exclusive methods write. The unit of `key` on an exclusive method. */
export declare function table<T>(): Field<{ read: PeekRows<T>; merge: PeekRows<T>; exclusive: Rows<T>; exact: Rows<T> }>;

interface Family<H> { at(key: string): H; peekEntries(): Iterable<readonly [string, H]> }
/** One mergeable field per key, created on first use. Nests. */
export declare function each<H extends Record<Where, unknown>>(field: Field<H>): Field<{ [W in Where]: Family<H[W]> }>;

// ---- methods --------------------------------------------------------------------

export interface Ctx {
  /** Id of this call, the same on every retry. Not a clock and not an order. */
  readonly callId: string;
  /** Clock of the machine running the call. Copies disagree by their clock error. */
  readonly now: number;
  /** Region of the caller. */
  readonly region: string;
}
export interface ReadCtx extends Ctx {
  /** Time since this copy last synced. Writes made elsewhere since then are missing, and possibly a few older ones. */
  readonly sinceSyncMs: number;
}

declare const signature: unique symbol;
export interface Method<C extends "read" | "merge" | "exclusive", A, R> { readonly class: C; readonly [signature]: (args: A) => R }

/** An async method would lose its atomicity, so a returned promise is a type error. */
type Sync<R> = R extends PromiseLike<unknown> ? never : R;

export interface Classes<S extends Shape> {
  /** Runs on the nearest copy. */
  read<A, R>(fn: (s: View<S, "read">, args: A, ctx: ReadCtx) => Sync<R>): Method<"read", A, R>;
  /** Runs on the nearest copy. Its writes commute because the handles offer nothing else. */
  merge<A, R>(fn: (s: View<S, "merge">, args: A, ctx: Ctx) => Sync<R>): Method<"merge", A, R>;
  /** Runs on the leader, one at a time. */
  exclusive: {
    <A, R>(fn: (s: View<S, "exclusive">, args: A, ctx: Ctx) => Sync<R>): Method<"exclusive", A, R>;
    /**
     * `key` names an argument. Two exclusive calls are ordered unless both have
     * a key and the keys differ. One leader satisfies that today; several may later.
     */
    <K extends string, A extends Record<K, string>, R>(opts: { key: K }, fn: (s: View<S, "exclusive">, args: A, ctx: Ctx) => Sync<R>): Method<"exclusive", A, R>;
    /**
     * `acknowledged`: sees every write acknowledged before the call began (v1's `fresh`).
     * `everything`: also holds merges on all copies until it is done, so none
     * lands after it unseen. For "close the poll and publish the count".
     * Both cost a round trip to the farthest copy, and do not run if one is unreachable.
     */
    <A, R>(opts: { sees: "acknowledged" | "everything" }, fn: (s: View<S, "exact">, args: A, ctx: Ctx) => Sync<R>): Method<"exclusive", A, R>;
  };
}

export type Methods = Record<string, Method<any, any, any>>;
export interface Elastic<S extends Shape, P, M extends Methods> { readonly name: string; readonly state: S; readonly methods: M; readonly [signature]: (params: P) => void }

export declare function defineElastic<S extends Shape, P, M extends Methods>(spec: {
  /** Type name. Many objects share it; each has its own id. */
  name: string;
  state: S;
  /** Runs once per id, on the leader, before any other call. */
  create: (s: View<S, "exclusive">, params: P) => void;
  methods: (is: Classes<S>) => M;
}): Elastic<S, P, M>;

// ---- calling ----------------------------------------------------------------------

export interface CallOptions {
  /**
   * Idempotency key. Pass one when your own caller may retry (a browser, a
   * queue). The client makes one per call otherwise, which covers its own retries.
   */
  key?: string;
  /** This key may have been sent before. Costs a round trip to the farthest copy, and guarantees one run. */
  retry?: boolean;
}
type Call<A, R> = unknown extends A ? (args?: undefined, opts?: CallOptions) => Promise<R> : (args: A, opts?: CallOptions) => Promise<R>;
export type Stub<M extends Methods> = { readonly [K in keyof M]: M[K] extends Method<any, infer A, infer R> ? Call<A, R> : never };

/** Every failure answers the one question a caller has: did it run? */
export declare class ElasticError extends Error {
  readonly ran: "no" | "unknown";
  readonly code: "overloaded" | "unreachable" | "not_created" | "bad_argument" | "threw";
}

export interface Client<P, M extends Methods> {
  /** Idempotent: an existing object is left alone. */
  create(id: string, params: P): Promise<{ created: boolean }>;
  get(id: string, from: { region: string }): Stub<M>;
  /** Calls made through one session see their own earlier writes, and reads never go back. Keep `token()` in a cookie. */
  session(id: string, from: { region: string; token?: string }): { readonly object: Stub<M>; token(): string };
  destroy(id: string): Promise<void>;
}
export declare function elasticClient<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, namespace: unknown): Client<P, M>;

// ---- testing ------------------------------------------------------------------------

/**
 * The simulator behind the same client. Unlike v1 it starts with a copy in
 * every region and holds gossip back, so two calls really do run apart.
 */
export declare function simulate<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, opts?: { seed?: number; copies?: "everywhere" | "autoscale" }): Client<P, M> & {
  /** Let every copy catch up. */
  settle(): Promise<void>;
  /** The settled state. */
  exact(id: string): Promise<View<S, "exact">>;
};

/**
 * Runs random calls on random copies, all pairs of methods included, and
 * shrinks the first run that breaks `rule`. Finds what types cannot: a merge
 * that decides from a peek().
 */
export declare function explore<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, opts: {
  params: P;
  calls: { [K in keyof M]?: M[K] extends Method<any, infer A, any> ? (rand: () => number) => A : never };
  rule: (s: View<S, "exact">) => boolean;
  runs?: number;
}): Promise<{ ok: true } | { ok: false; seed: number; calls: { region: string; method: keyof M; args: unknown }[] }>;
