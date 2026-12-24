/** The objects under test. State stays small unless the experiment is about state size. */
import { defineElastic, lattice } from "@rt/define.js";

export interface Mix {
  v: number;
  seq: number;
  c: Record<string, number>;
  blob: string;
}
const mix0 = (): Mix => ({ v: 0, seq: 0, c: {}, blob: "" });

/** One register (exclusive) and one counter (merge). `blob` pads the state to a chosen size. */
export const Mixed = defineElastic<Mix, { blobBytes?: number }>({
  name: "Mixed",
  state: mix0,
  init: (p) => ({ ...mix0(), blob: "x".repeat(p?.blobBytes ?? 0) }),
  join(a, b) {
    if (b.seq > a.seq) [a.v, a.seq] = [b.v, b.seq];
    if (b.blob.length > a.blob.length) a.blob = b.blob;
    lattice.maxMap(a.c, b.c);
    return a;
  },
  read: { get: (s) => ({ v: s.v, count: lattice.sum(s.c) }) },
  merge: { add: (s, _a, ctx) => ({ ...mix0(), c: { [ctx.replica]: (s.c[ctx.replica] ?? 0) + 1 } }) },
  exclusive: { incr: (s, _a, ctx) => ({ result: s.v + 1, delta: { ...mix0(), v: s.v + 1, seq: ctx.seq } }) },
});

export interface Stock {
  /** token -> user */
  sold: Record<string, string>;
}

/** A pool of identical units. `buy {n}` takes n of them in one op. */
export const Pool = defineElastic<Stock, { units: number }>({
  name: "Pool",
  state: () => ({ sold: {} }),
  join: (a, b) => (lattice.union(a.sold, b.sold), a),
  read: { sold: (s) => Object.keys(s.sold).length },
  escrow: {
    total: (p) => p.units,
    ops: {
      buy: {
        take: (a: { n?: number }) => a.n ?? 1,
        apply: (_s, a: { user?: string }, tokens) => ({
          result: { tokens },
          delta: { sold: Object.fromEntries(tokens.map((t) => [t, a.user ?? "?"])) },
        }),
        exhausted: () => ({ soldOut: true }),
      },
    },
  },
  exclusive: { noop: () => ({ result: true }) },
});

/** The same sale with every buy ordered at the leader. */
export const PoolX = defineElastic<Stock & { n: number }, { units: number }>({
  name: "PoolX",
  state: () => ({ sold: {}, n: 0 }),
  init: (p) => ({ sold: {}, n: p.units }),
  join: (a, b) => ((a.n = Math.max(a.n, b.n)), lattice.union(a.sold, b.sold), a),
  read: { sold: (s) => Object.keys(s.sold).length },
  exclusive: {
    buy: (s, a: { n?: number; user?: string }) => {
      const k = Object.keys(s.sold).length;
      const n = a.n ?? 1;
      if (k + n > s.n) return { result: { soldOut: true } };
      const tokens = Array.from({ length: n }, (_, i) => k + i);
      return { result: { tokens }, delta: { n: 0, sold: Object.fromEntries(tokens.map((t) => [t, a.user ?? "?"])) } };
    },
  },
});
