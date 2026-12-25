/**
 * The API for authors: `defineElastic({ name, state, create, methods })`.
 *
 * State is made of typed fields (fields.ts). A method is a read, a merge or an
 * exclusive, and gets handles that offer only what is safe there. The rest is
 * generated: the join, the deltas, and how nodes of different versions treat
 * each other's state.
 */
import { type ElasticDef, type OpClass, type ReadCtx as CoreReadCtx, type WriteCtx, checkVersion } from "./define.js";
import { ElasticError } from "./errors.js";
import type { Till } from "./escrow.js";
import { type Kind, type Run, type Shape, type View, type Where, putAndTaken } from "./fields.js";

export interface Ctx {
  /** The caller's idempotency key, if it sent one: the same on every retry. */
  readonly key?: string;
  /** Clock of the machine that runs the call. Machines disagree by their clock error. */
  readonly now: number;
  /** Region of the caller. */
  readonly region: string;
}
export interface ReadCtx extends Ctx {
  /** Time since this copy last heard from the leader (0 on the leader). */
  readonly sinceSyncMs: number;
  /** Every write acknowledged anywhere more than this long ago is visible. Grows while any copy is out of contact. */
  readonly stalenessMs: number;
}

declare const signature: unique symbol;
export interface Method<C extends OpClass, A, R> {
  readonly class: C;
  readonly [signature]: (args: A) => R;
}

type Fn = (...args: any[]) => unknown;
type Data = readonly unknown[] | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown> | Date | Uint8Array | null | undefined;
type IsAny<T> = 0 extends 1 & T ? true : false;
/** Is a property of `T` a function, i.e. is `T` a handle, an iterator or the like? */
type IsHandle<T> = T extends Data ? false : T extends object ? (true extends { [K in keyof T]-?: IsAny<T[K]> extends true ? false : T[K] extends Fn ? true : false }[keyof T] ? true : false) : false;
type HoldsHandle<T> = T extends Data ? false : T extends object ? (true extends { [K in keyof T]-?: IsAny<T[K]> extends true ? false : IsHandle<T[K]> }[keyof T] ? true : false) : false;
/**
 * What a method may return. Not a promise: an async method would lose its
 * atomicity. Not a function, a handle or what `take` returned: these live only
 * while the method runs. (`s.votes` or `s.votes.peek` for `s.votes.peek()`.)
 */
type Result<R> = IsAny<R> extends true ? R : R extends PromiseLike<unknown> | Fn ? never : true extends IsHandle<R> | HoldsHandle<R> ? never : R;

export interface Classes<S extends Shape> {
  /** Runs on the nearest copy and changes nothing. */
  read<A, R>(fn: (s: View<S, "read">, args: A, ctx: ReadCtx) => Result<R>): Method<"read", A, R>;
  /**
   * Runs on the nearest copy. Its writes commute because the handles offer
   * nothing else. May run again from the start if a `take` had to look
   * elsewhere, so it must have no side effects.
   */
  merge<A, R>(fn: (s: View<S, "merge">, args: A, ctx: Ctx) => Result<R>): Method<"merge", A, R>;
  /** Runs on the leader, one at a time. */
  exclusive: {
    <A, R>(fn: (s: View<S, "exclusive">, args: A, ctx: Ctx) => Result<R>): Method<"exclusive", A, R>;
    /**
     * `key` names a string argument. Two exclusive calls are ordered unless
     * both have a key and the keys differ. Today one leader orders them all;
     * code that relies on more than the promise may break later.
     */
    <K extends string, A extends Record<K, string>, R>(opts: { key: K }, fn: (s: View<S, "exclusive">, args: A, ctx: Ctx) => Result<R>): Method<"exclusive", A, R>;
    /**
     * Sees every write acknowledged before the call began, so `value()` works
     * on every field. Costs a round trip to the farthest copy, and does not
     * run if a copy cannot be reached. Writes accepted while it runs are not in it.
     */
    <A, R>(opts: { sees: "acknowledged" }, fn: (s: View<S, "exact">, args: A, ctx: Ctx) => Result<R>): Method<"exclusive", A, R>;
  };
}

export type Methods = Record<string, Method<any, any, any>>;

/** An elastic object's definition. Give it to `elasticObject`, `elasticClient` and `simulate`. */
export interface Elastic<S extends Shape = any, P = any, M extends Methods = any> {
  readonly name: string;
  readonly state: S;
  readonly methods: M;
  /** What hosts and adapters run. Not for application code. */
  readonly core: ElasticDef;
  readonly [signature]?: (params: P) => void;
}

export interface ElasticSpec<S extends Shape, P, M extends Methods> {
  /** Type name. Many objects share it; each has its own id. */
  name: string;
  /**
   * Raise it (default 1) when a field is removed or renamed, or a method
   * changes its class. Nodes on older code then forward calls until they are
   * upgraded. Adding a field or a method does not need it.
   */
  version?: number;
  /**
   * New field name -> its name before `version` was raised; if it had several,
   * all of them, because a deploy may skip a version. The kind must be the
   * same. Not for a `quantity`.
   */
  renamed?: { readonly [K in keyof S]?: string | readonly string[] };
  /**
   * Fields that older versions had. Their content is dropped. Without this,
   * state that holds such a field is refused. Do not use the names again.
   */
  removed?: readonly string[];
  state: S;
  /** Runs once in the life of an object, before any other call. */
  create: (s: View<S, "exclusive">, params: P) => void;
  methods: (is: Classes<S>) => M;
  /** Numbers for `admin(id).stats()`. */
  summary?: (s: View<S, "read">) => Record<string, number>;
}

interface Def {
  class: OpClass;
  fn: (s: any, args: any, ctx: any) => unknown;
  key?: string;
  sees?: "acknowledged";
}

const isAsync = (f: unknown) => Object.prototype.toString.call(f) === "[object AsyncFunction]";

/** Field and method names end up as keys of plain objects, and stubs must not look like promises. */
function checkName(what: string, name: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || name in {} || name === "then") throw new Error(`${what}: "${name}" cannot be used as a name`);
}

const method = (cls: OpClass, a: any, b?: any): any => {
  const [opts, fn] = typeof a === "function" ? [{}, a] : [a, b];
  if (typeof fn !== "function") throw new Error(`${cls}() needs a function`);
  if (isAsync(fn)) throw new Error(`${cls}() needs a synchronous function: an await would break the method's atomicity`);
  if (opts.sees !== undefined && opts.sees !== "acknowledged") throw new Error(`sees: ${JSON.stringify(opts.sees)} is not supported; only "acknowledged" is`);
  return { class: cls, fn, key: opts.key, sees: opts.sees } satisfies Def;
};
const classes = {
  read: (fn: any) => method("read", fn),
  merge: (fn: any) => method("merge", fn),
  exclusive: (a: any, b?: any) => method("exclusive", a, b),
};

export function defineElastic<S extends Shape, P, M extends Methods>(spec: ElasticSpec<S, P, M>): Elastic<S, P, M> {
  const { name, version, summary } = spec;
  if (!name) throw new Error("an elastic object needs a name");
  checkVersion(name, version);
  const fields = spec.state as unknown as Record<string, Kind>;
  const names = Object.keys(fields).sort();
  for (const f of names) {
    checkName(`${name}.state`, f);
    if (typeof fields[f]?.open !== "function") throw new Error(`${name}.state.${f} is not a field: use quantity(), counter(), register(), ...`);
  }
  if (typeof spec.create !== "function" || isAsync(spec.create)) throw new Error(`${name}.create must be a synchronous function`);
  const removed = spec.removed ?? [];
  if (removed.length && (version ?? 1) < 2) throw new Error(`${name}: raise version when you remove a field`);
  for (const f of removed) if (Object.hasOwn(fields, f)) throw new Error(`${name}: ${f} is in removed, but it is still a field; a new field needs a new name`);
  const renamed = Object.fromEntries(Object.entries(spec.renamed ?? {}).map(([f, was]) => [f, [was as string | string[]].flat()]));
  const sources = Object.values(renamed).flat();
  for (const old of sources) {
    if (sources.filter((x) => x === old).length > 1 || removed.includes(old)) throw new Error(`${name}: ${old} can become one field only`);
  }
  for (const [f, was] of Object.entries(renamed)) {
    if (!Object.hasOwn(fields, f)) throw new Error(`${name}: renamed.${f} is not a field`);
    for (const old of was) if (Object.hasOwn(fields, old)) throw new Error(`${name}: ${f} was ${old}, but ${old} is still a field`);
    if (fields[f]!.kind === "quantity") throw new Error(`${name}: ${f} is a quantity and cannot be renamed, because copies hold units under its name`);
    if ((version ?? 1) < 2) throw new Error(`${name}: raise version when you rename a field`);
  }
  const defs = spec.methods(classes as Classes<S>) as unknown as Record<string, Def>;
  for (const [m, d] of Object.entries(defs)) {
    checkName(`${name}.methods`, m);
    if (typeof d?.fn !== "function" || !d.class) throw new Error(`${name}.${m} must be made with read(), merge() or exclusive()`);
  }

  const view = viewer(name, fields);
  /** Run `f` on handles, and return its result and the delta it wrote. */
  const run = (where: Where, state: any, writer: string, till: Till | null, f: (s: any) => unknown) => {
    const delta: Record<string, any> = {};
    const r: Run = { where, writer, till, live: true };
    try {
      const result = f(view(state, delta, r));
      return { result, delta: Object.keys(delta).length ? delta : undefined };
    } finally {
      r.live = false;
    }
  };
  const callCtx = (ctx: WriteCtx): Ctx => ({ now: ctx.now, region: ctx.origin, ...(ctx.key !== undefined && { key: ctx.key }) });
  const empty = () => Object.fromEntries(names.map((f) => [f, fields[f]!.empty()]));

  const core: ElasticDef = {
    name,
    version,
    kinds: Object.fromEntries(names.map((f) => [f, fields[f]!.kind])),
    renamed,
    removed,
    state: empty,
    join(into: any, from: any) {
      for (const f of names) if (from[f] !== undefined) into[f] = fields[f]!.join(into[f], from[f]);
      return into;
    },
    compact(state: any, finished) {
      const tally = { entries: 0, removed: 0 };
      const out = Object.fromEntries(names.map((f) => [f, fields[f]!.compact ? fields[f]!.compact!(state[f], finished, tally) : state[f]]));
      return { state: out, ...tally };
    },
    // Runs on partial deltas too. Fields that are no longer declared are dropped.
    migrate: (old: any) => {
      const out: any = {};
      for (const f of names) {
        const parts = [...(Object.hasOwn(renamed, f) ? renamed[f]! : []), f].map((n) => old[n]).filter((x) => x !== undefined);
        if (parts.length) out[f] = parts.length === 1 ? parts[0] : parts.reduce((a, b) => fields[f]!.join(a, b), fields[f]!.empty());
      }
      return out;
    },
    pools: Object.fromEntries(names.filter((f) => fields[f]!.kind === "quantity").map((f) => [f, { typicalTake: fields[f]!.typicalTake }])),
    units: (state: any) => Object.fromEntries(names.filter((f) => fields[f]!.kind === "quantity").map((f) => [f, putAndTaken(state[f] ?? {})])),
    classOf: (op) => (Object.hasOwn(defs, op) ? defs[op]!.class : undefined),
    fresh: new Set(Object.keys(defs).filter((m) => defs[m]!.sees)),
    init: (params, till) => run("exclusive", empty(), "create", till, (s) => notAsync(spec.create(s, params), "create")).delta,
    read: (op, state, args, ctx: CoreReadCtx) =>
      run("read", state, ctx.replica, null, (s) => defs[op]!.fn(s, args, { ...callCtx(ctx), sinceSyncMs: ctx.sinceSyncMs, stalenessMs: ctx.stalenessMs } satisfies ReadCtx)).result,
    write(op, state, args, ctx, till) {
      const d = defs[op]!;
      if (d.key !== undefined && typeof args?.[d.key] !== "string") throw new ElasticError("bad_argument", `${name}.${op}: ${d.key} must be a string`);
      return run(d.sees ? "exact" : d.class, state, ctx.replica, till, (s) => d.fn(s, args, callCtx(ctx)));
    },
    summary: summary && ((state) => run("read", state, "", null, summary).result as Record<string, number>),
  };
  return Object.freeze({ name, state: spec.state, methods: defs as unknown as M, core });
}

/** The first argument of a method: one handle per field, made when it is first used. */
function viewer(name: string, fields: Record<string, Kind>) {
  const RUN = Symbol("run");
  const proto = {};
  for (const [f, kind] of Object.entries(fields)) {
    Object.defineProperty(proto, f, {
      enumerable: true,
      get(this: any) {
        const { state, delta, run, open } = this[RUN];
        return (open[f] ??= kind.open({
          path: `${name}.${f}`,
          field: f,
          run,
          base: state[f] ?? kind.empty(),
          own: () => delta[f],
          draft: () => (delta[f] ??= kind.empty()),
        }));
      },
      set() {
        throw new ElasticError("threw", `${name}.${f} is a field: call a method on it instead of assigning to it`);
      },
    });
  }
  Object.freeze(proto);
  return (state: any, delta: any, run: Run) => Object.freeze(Object.create(proto, { [RUN]: { value: { state, delta, run, open: {} } } }));
}

function notAsync(v: unknown, op: string) {
  if (typeof (v as any)?.then !== "function") return;
  (v as any).then(undefined, () => {});
  throw new ElasticError("bad_argument", `${op} returned a promise: methods must be synchronous`);
}

export type Settled<E> = E extends Elastic<infer S, any, any> ? View<S, "settled"> : never;

/** Look at a snapshot of an object's state, as `audit()` returns it, through exact, read-only handles. */
export function settled<S extends Shape>(def: Elastic<S, any, any>, state: unknown): View<S, "settled"> {
  return viewer(def.name, def.state as any)(state, {}, { where: "settled", writer: "", till: null, live: true });
}
