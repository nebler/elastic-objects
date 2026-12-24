/**
 * What keeps an object's own code honest:
 *
 *  - `readonly(state)`: handlers get a view that throws on any write. State
 *    changes only through the delta that the handles record, because only that is
 *    journaled and gossiped. `s.n++` used to be acknowledged and then lost.
 *  - `detach(value)`: a deep copy of what a handler returned, taken before
 *    anything is committed. It strips the views, shares nothing with state or
 *    arguments, and refuses what the journal cannot store.
 */
import { ElasticError } from "./errors.js";

const views = new WeakMap<object, object>();
const targets = new WeakMap<object, object>();

const refuse = (what: string): never => {
  throw new ElasticError("threw", `elastic state is read-only inside a method: tried to ${what}. Write through a handle, e.g. set() with a changed copy.`);
};
const wrap = (v: any) => (typeof v === "object" && v !== null ? readonly(v) : v);
const plainProto = (t: object) => {
  const p = Object.getPrototypeOf(t);
  return p === Object.prototype || p === null;
};

const WRITES: Record<string, Set<string>> = {
  Map: new Set(["set", "delete", "clear", "getOrInsert", "getOrInsertComputed"]),
  Set: new Set(["add", "delete", "clear"]),
  Uint8Array: new Set(["set", "fill", "sort", "reverse", "copyWithin", "setFromBase64", "setFromHex"]),
};
const kindOf = (t: object) =>
  t instanceof Map ? "Map" : t instanceof Set ? "Set" : t instanceof Date ? "Date" : t instanceof Uint8Array ? "Uint8Array" : "";

const readers: Record<string, (t: any) => Record<PropertyKey, unknown>> = {
  Map: (t: Map<any, any>) => {
    const entries = function* () { for (const [k, v] of t) yield [wrap(k), wrap(v)]; };
    return {
      get: (k: any) => wrap(t.get(raw(k))),
      has: (k: any) => t.has(raw(k)),
      keys: function* () { for (const k of t.keys()) yield wrap(k); },
      values: function* () { for (const v of t.values()) yield wrap(v); },
      entries,
      [Symbol.iterator]: entries,
      forEach: (f: any) => t.forEach((v, k) => f(wrap(v), wrap(k), readonly(t))),
    };
  },
  Set: (t: Set<any>) => {
    const values = function* () { for (const v of t) yield wrap(v); };
    return {
      has: (v: any) => t.has(raw(v)),
      keys: values,
      values,
      entries: function* () { for (const v of t) yield [wrap(v), wrap(v)]; },
      [Symbol.iterator]: values,
      forEach: (f: any) => t.forEach((v) => f(wrap(v), wrap(v), readonly(t))),
    };
  },
  Date: () => ({}),
  // These would hand out a writable window onto the bytes.
  Uint8Array: (t: Uint8Array) => ({ buffer: t.slice().buffer, subarray: (a?: number, b?: number) => t.slice(a, b) }),
};

const handler: ProxyHandler<any> = {
  get(t, k, view) {
    const kind = kindOf(t);
    if (kind) {
      if (typeof k === "string" && (WRITES[kind]?.has(k) || (kind === "Date" && k.startsWith("set")))) return () => refuse(`call ${kind}.${k}()`);
      const own = readers[kind]!(t);
      if (Object.hasOwn(own, k)) return own[k];
      const v = t[k];
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        // Callbacks get the collection as an argument, and a set operation returns the members: work on a copy.
        const on = kind === "Set" ? new Set([...t].map(wrap)) : kind === "Uint8Array" && typeof args[0] === "function" ? t.slice() : t;
        const out = v.apply(on, args);
        return out === t ? view : out; // valueOf()
      };
    }
    // A map keyed by user input must not find `constructor` or `toString`.
    if (typeof k === "string" && !Object.hasOwn(t, k) && !Array.isArray(t) && plainProto(t)) return undefined;
    return wrap(t[k]);
  },
  has: (t, k) => (typeof k === "string" && plainProto(t) ? Object.hasOwn(t, k) : k in t),
  // Otherwise a descriptor's `value` would be the real, writable object. (The
  // language forbids changing the value of a property that is frozen.)
  getOwnPropertyDescriptor(t, k) {
    const d = Object.getOwnPropertyDescriptor(t, k);
    return d?.configurable ? { ...d, value: wrap(d.value) } : d;
  },
  set: (_t, k) => refuse(`set ${JSON.stringify(String(k))}`),
  deleteProperty: (_t, k) => refuse(`delete ${JSON.stringify(String(k))}`),
  defineProperty: (_t, k) => refuse(`define ${JSON.stringify(String(k))}`),
  setPrototypeOf: () => refuse("change a prototype"),
  preventExtensions: () => refuse("freeze it"),
};

/** A deep read-only view of `v`. Views are cached, so asking twice is cheap. */
export function readonly<T>(v: T): T {
  if (typeof v !== "object" || v === null || targets.has(v)) return v;
  const known = views.get(v);
  if (known) return known as T;
  const p: object = new Proxy(v as object, handler);
  views.set(v, p);
  targets.set(p, v);
  return p as T;
}

/** What a view is a view of. For read-only use: looking through a view costs several times as much. */
export const raw = (v: any) => (typeof v === "object" && v !== null ? (targets.get(v) ?? v) : v);

/** Set an own property, also when the key is `__proto__` (plain assignment would set the prototype). */
export function put(o: Record<string, any>, k: string, v: unknown): void {
  if (k === "__proto__") Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
  else o[k] = v;
}

/**
 * Deep copy. `strict` accepts only what the journal can store; otherwise
 * anything structured clone can carry passes.
 */
export function detach<T>(value: T, strict = true): T {
  const copy = (v: any): any => {
    if (typeof v === "function" || typeof v === "symbol") throw new ElasticError("bad_argument", `elastic state and results cannot hold a ${typeof v}`);
    if (typeof v !== "object" || v === null) return v;
    const x = raw(v);
    if (Array.isArray(x)) return Array.from(x, copy);
    switch (kindOf(x)) {
      case "Map": return new Map([...x].map(([k, y]) => [copy(k), copy(y)]));
      case "Set": return new Set([...x].map(copy));
      case "Date": return new Date(x.getTime());
      case "Uint8Array": return new Uint8Array(x);
    }
    if (!plainProto(x)) {
      if (!strict) return structuredClone(x);
      const name = x.constructor?.name ?? "class instance";
      throw new ElasticError("bad_argument", `elastic state cannot hold a ${name}${ArrayBuffer.isView(x) ? " (use Uint8Array for bytes)" : ""}`);
    }
    const out = {};
    for (const k of Object.keys(x)) put(out, k, copy(x[k]));
    return out;
  };
  return copy(value);
}
