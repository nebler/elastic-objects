/**
 * Two copies of one object, by hand, without its labels.
 *
 * The repository's `explore` trusts the label: an exclusive method always runs
 * at the leader there, and two exclusives are never tried apart. Here every
 * method runs with every handle at any copy, so the question "what if this one
 * were not ordered?" has an answer.
 *
 * A node of the search is what everybody agrees on: state, free units, time.
 * From it two calls run in three ways:
 *
 *   apart  x at copy A, y at copy B, neither sees the other; then joined
 *   xy     x, everybody hears it, y
 *   yx     y, everybody hears it, x
 */
import { inspect, isDeepStrictEqual } from "node:util";
import { type Range, Till } from "@rt/core/escrow.js";
import { firstState } from "@rt/core/create.js";
import { detach } from "@rt/core/guard.js";
import { Schema } from "@rt/core/schema.js";
import { contents } from "@rt/explore.js";
import { type Elastic, defineElastic } from "@rt/index.js";
import { settled } from "@rt/core/elastic.js";

/** Copies plain state. The runtime's `structuredClone` does the same and takes ten times as long. */
const clone = (v: any): any => {
  if (typeof v !== "object" || v === null) return v;
  if (Array.isArray(v)) return v.map(clone);
  const out: any = {};
  for (const k in v) out[k] = clone(v[k]);
  return out;
};

export type Label = "read" | "merge" | "exclusive" | "exclusive+sees";
export interface Call {
  method: string;
  args: any;
}
export interface Node {
  state: any;
  /** Free units per pool. */
  free: Record<string, number[]>;
  /** The next new serial, per copy and pool. */
  minted: Record<string, number>;
  /** `minted` when two copies parted. Serials below it are the old ones. */
  mark?: Record<string, number>;
  now: number;
  path: Call[];
}
export interface Ran {
  delta: any;
  answer: unknown;
  taken: Map<string, number>;
  puts: Map<string, number>;
}
export const TICK = "(time passes)";

/** New units of copy B. Each copy numbers its own, so a call gets the same serials in every order. */
const B_UNITS = 1_000_000;
/**
 * The order in which a copy takes units: old ones first, A from the front and B
 * from the back, then its own new ones, then the other's. So two calls that are
 * both served get the same serials whichever goes first.
 */
function queue(n: Node, pool: string, writer: "A" | "B"): number[] {
  const mark = n.mark?.[`A${pool}`] ?? Infinity;
  const place = (u: number) => (u < mark ? 0 : u >= B_UNITS === (writer === "B") ? 1 : 2);
  return [...(n.free[pool] ?? [])].sort((a, b) => place(a) - place(b) || (writer === "B" && a < mark ? b - a : a - b));
}

/** Which handles did a method use? "stock.take", "votes.peek". */
export type Uses = Map<string, Set<string>>;

function spy(handle: any, field: string, seen: Set<string>): any {
  return new Proxy({}, {
    get(_t, op) {
      const v = handle[op];
      if (typeof v !== "function") return v;
      return (...args: any[]) => {
        if (op !== "at") seen.add(`${field}.${String(op)}`);
        const out = v(...args);
        if (op === "at") return spy(out, field, seen);
        // Entries of an `each` are handles too; rows of a table are plain data.
        if (op === "peekEntries" || op === "entries") {
          return (function* () {
            for (const [k, h] of out) yield [k, h && typeof h === "object" && typeof h.peek === "function" ? spy(h, field, seen) : h];
          })();
        }
        return out;
      };
    },
  });
}

export class Bench {
  readonly schema: Schema;
  readonly labels: Record<string, Label>;
  readonly keys: Record<string, string | undefined>;
  readonly uses: Uses = new Map();
  private free_: Elastic;
  readonly start: Node;

  constructor(
    readonly def: Elastic<any, any, any>,
    params: unknown,
    now: number,
  ) {
    this.schema = new Schema(def.core);
    const defs = def.methods as Record<string, { class: string; fn: any; key?: string; sees?: string }>;
    this.labels = Object.fromEntries(Object.entries(defs).map(([m, d]) => [m, (d.class === "exclusive" && d.sees ? "exclusive+sees" : d.class) as Label]));
    this.keys = Object.fromEntries(Object.entries(defs).map(([m, d]) => [m, d.key]));
    // The same code, all of it allowed everything.
    this.free_ = defineElastic({
      name: def.name,
      state: def.state,
      create() {},
      methods: ({ exclusive }: any) =>
        Object.fromEntries(
          Object.entries(defs).map(([m, d]) => {
            const seen = new Set<string>();
            this.uses.set(m, seen);
            const fields = Object.keys(def.state);
            return [m, (exclusive as any)({ sees: "acknowledged" }, (s: any, a: any, c: any) => {
              const view = Object.create(null, Object.fromEntries(fields.map((f) => [f, { get: () => spy(s[f], f, seen), enumerable: true }])));
              return d.fn(view, a, { ...c, sinceSyncMs: 0, stalenessMs: 0 }) as any;
            })];
          }),
        ),
    } as any);
    const first = firstState(this.schema, params as any);
    const state = first.delta === undefined ? def.core.state() : this.schema.join(def.core.state(), clone(first.delta));
    const node: Node = { state, free: {}, minted: {}, now, path: [] };
    this.start = this.addPuts(node, first.puts);
  }

  private addPuts(n: Node, puts: ReadonlyMap<string, number>, writer: "A" | "B" = "A"): Node {
    if (!puts.size) return n;
    const [free, minted] = [{ ...n.free }, { ...n.minted }];
    for (const [pool, k] of puts) {
      const lo = minted[writer + pool] ?? (writer === "B" ? B_UNITS : 0);
      minted[writer + pool] = lo + k;
      free[pool] = [...(free[pool] ?? []), ...Array.from({ length: k }, (_, i) => lo + i)];
    }
    return { ...n, free, minted };
  }

  /** Run a call on what `n` knows. `n` is not changed. */
  run(n: Node, c: Call, writer: "A" | "B", now = n.now): Ran {
    const till = new Till(
      {
        count: (p) => n.free[p]?.length ?? 0,
        peek: (p, k, skip) => queue(n, p, writer).slice(skip, skip + k).map((u): Range => [u, u + 1]),
        room: () => Number.MAX_SAFE_INTEGER,
        leased: () => true,
      },
      { get: () => 0 },
    );
    try {
      const out = this.free_.core.write(c.method, n.state, clone(c.args), { region: writer, replica: writer, origin: writer, now, seq: 1 } as any, till);
      return { delta: out.delta === undefined ? undefined : detach(out.delta), answer: detach(out.result, false), taken: till.taken, puts: till.puts };
    } catch (e) {
      return { delta: undefined, answer: `threw: ${(e as Error).message}`, taken: new Map(), puts: new Map() };
    } finally {
      till.close();
    }
  }

  /** Take the units of a run out of the pools. */
  private spend(n: Node, r: Ran, writer: "A" | "B"): Node {
    if (!r.taken.size) return n;
    const free = { ...n.free };
    for (const [p, k] of r.taken) free[p] = queue(n, p, writer).slice(k);
    return { ...n, free };
  }

  private join(state: any, ...deltas: any[]) {
    let s = clone(state);
    for (const d of deltas) if (d !== undefined) s = this.schema.join(s, d);
    return s;
  }

  /** `c` happened and everybody knows. */
  after(n: Node, c: Call, r: Ran, writer: "A" | "B", now = n.now): Node {
    const m = this.addPuts(this.spend(n, r, writer), r.puts, writer);
    return { ...m, state: r.delta === undefined ? n.state : this.join(n.state, r.delta), now, path: [...n.path, c] };
  }

  view(state: any) {
    return settled(this.def, state) as any;
  }
  contents(state: any) {
    return contents(this.def, this.view(state));
  }

  private parted = new WeakMap<Node, Node>();
  private part(n: Node): Node {
    let p = this.parted.get(n);
    if (!p) this.parted.set(n, (p = { ...n, mark: n.minted }));
    return p;
  }
  /** Did it leave the state as it was? A refused purchase that puts its seat back did. */
  private quiet(before: any, delta: any) {
    // Only units can be put back.
    if (delta !== undefined && Object.keys(delta).some((f) => (this.def.core.kinds as Record<string, string>)[f] !== "quantity")) return false;
    return delta === undefined || same(this.contents(before), this.contents(this.join(before, delta)));
  }

  private memo = new WeakMap<Node, Map<string, { ran: Ran; next: Node }>>();
  /** `c` run on `n` at one copy, and what everybody knows afterwards. Kept, because each call meets many others. */
  private first(n: Node, c: Call, writer: "A" | "B", now: number) {
    let m = this.memo.get(n);
    if (!m) this.memo.set(n, (m = new Map()));
    const k = `${writer}${c.method}${JSON.stringify(c.args)}`;
    let got = m.get(k);
    if (!got) {
      const ran = this.run(n, c, writer, now);
      m.set(k, (got = { ran, next: this.after(n, c, ran, writer, now) }));
    }
    return got;
  }

  /** Null if neither call writes anything: then nothing can go wrong. */
  trio(at: Node, x: Call, y: Call) {
    const n = this.part(at);
    const [tx, ty] = [n.now, n.now + 1];
    const { ran: a, next: n1 } = this.first(n, x, "A", tx);
    const { ran: y2, next: n2 } = this.first(n, y, "B", ty);
    if (a.delta === undefined && y2.delta === undefined) return null;
    // The units that x took are gone everywhere. Nothing else is known at B.
    const b = a.taken.size ? this.run(this.spend(n, a, "A"), y, "B", ty) : y2;
    const state = this.join(n.state, a.delta, b.delta);
    const apart = { state, other: a.delta === undefined || b.delta === undefined ? state : this.join(n.state, b.delta, a.delta), answers: [a.answer, b.answer] };
    // The same with y first at the pool: it matters when both want the last units.
    let apart2 = apart;
    let a2none = false;
    if (a.taken.size && y2.taken.size) {
      const a2 = this.run(this.spend(n, y2, "B"), x, "A", tx);
      a2none = this.quiet(n.state, a2.delta);
      const st = this.join(n.state, a2.delta, y2.delta);
      apart2 = { state: st, other: this.join(n.state, y2.delta, a2.delta), answers: [a2.answer, y2.answer] };
    }
    const y1 = a.delta === undefined ? y2 : this.run(n1, y, "B", ty);
    const xy = { state: y1.delta === undefined ? n1.state : this.join(n1.state, y1.delta), answers: [a.answer, y1.answer] };
    const x2 = y2.delta === undefined ? a : this.run(n2, x, "A", tx);
    const yx = { state: x2.delta === undefined ? n2.state : this.join(n2.state, x2.delta), answers: [x2.answer, y2.answer] };
    // A call that left no trace may be left out: see `branches`.
    const alone = [...(a.taken.size && this.quiet(n.state, b.delta) ? [n1.state] : []), ...(apart2 !== apart && a2none ? [n2.state] : [])];
    return { apart, apart2, xy, yx, alone };
  }

  /** What the two copies agree on after they ran apart, joined with A first and with B first. */
  split(at: Node, as: Call[], bs: Call[]) {
    const n = this.part(at);
    const deltas: { A: any[]; B: any[] } = { A: [], B: [] };
    const answers: unknown[] = [];
    const silent = new Set<Call>();
    let pool: Node = n;
    for (const [w, calls] of [["A", as], ["B", bs]] as const) {
      let own: Node = { ...n, free: pool.free };
      for (const c of calls) {
        const r = this.run(own, c, w);
        answers.push(r.answer);
        if (r.delta !== undefined) deltas[w].push(r.delta);
        if (this.quiet(own.state, r.delta)) silent.add(c);
        // A copy can use the units that it has put itself; the other one cannot.
        own = this.after(own, c, r, w);
      }
      pool = { ...n, free: Object.fromEntries(Object.entries(own.free).map(([p, us]) => [p, us.filter((u) => n.free[p]?.includes(u))])) };
    }
    const one = this.join(n.state, ...deltas.A, ...deltas.B);
    const two = this.join(n.state, ...deltas.B, ...deltas.A);
    return { n, one, two, answers, silent };
  }

  /**
   * Longer branches: copy A runs `as`, copy B runs `bs`, neither hears the
   * other. Compared with every order that keeps each branch in its own order.
   * Null if it is right for one of them. A call that left no trace may be left
   * out of the order: a quantity may say "none left" while new units are on
   * their way (runtime/CONTRACT.md), and such an answer leaves no trace.
   */
  branches(at: Node, as: Call[], bs: Call[], rule?: (s: any) => boolean): { kind: "split" | "lost" | "rule"; answers: unknown[]; state: any } | null {
    const { n, one, two, answers, silent } = this.split(at, as, bs);
    const c1 = this.contents(one);
    if (!same(one, two) && !same(c1, this.contents(two))) return { kind: "split", answers, state: c1 };
    let fits = false;
    let rules = rule !== undefined;
    const go = (m: Node, i: number, j: number) => {
      if (i === as.length && j === bs.length) {
        fits ||= same(m.state, one) || same(this.contents(m.state), c1);
        rules &&= rule!(this.view(m.state));
        return;
      }
      if (i < as.length && silent.has(as[i]!)) go(m, i + 1, j);
      if (j < bs.length && silent.has(bs[j]!)) go(m, i, j + 1);
      if (i < as.length) go(this.after(m, as[i]!, this.run(m, as[i]!, "A"), "A"), i + 1, j);
      if (j < bs.length) go(this.after(m, bs[j]!, this.run(m, bs[j]!, "B"), "B"), i, j + 1);
    };
    go(n, 0, 0);
    if (!fits) return { kind: "lost", answers, state: c1 };
    return rules && !rule!(this.view(one)) ? { kind: "rule", answers, state: c1 } : null;
  }
}

export const same = isDeepStrictEqual;
export const show = (v: unknown) => inspect(v, { depth: 6, breakLength: Infinity });
export const showCall = (c: Call) => (c.method === TICK ? `${TICK} ${c.args} ms` : `${c.method}(${c.args === undefined ? "" : show(c.args)})`);
