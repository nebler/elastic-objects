/**
 * `explore(def, { params, calls, rule })` looks for what the types cannot
 * rule out: a merge that decides from a `peek()`.
 *
 *  1. Pairs. For every two methods it runs a call of each on two copies that
 *     do not see each other, joins the copies, and compares with running the
 *     same two calls one after the other, in both orders.
 *  2. Runs. It plays random calls from random regions on the simulator and
 *     checks `rule` once everything has settled.
 *
 * It finds counterexamples. Finding none proves nothing: use small pools of
 * arguments, so that calls meet (the same user, the same task).
 */
import { inspect, isDeepStrictEqual } from "node:util";
import { type Rand, seeded } from "./core/clock.js";
import { firstState } from "./core/create.js";
import { type Elastic, type Method, type Methods, settled } from "./core/elastic.js";
import { type Range, Till, Tokens } from "./core/escrow.js";
import type { Kind, Shape, View } from "./core/fields.js";
import { detach } from "./core/guard.js";
import { encode } from "./core/journal.js";
import { clone } from "./core/node.js";
import { Schema } from "./core/schema.js";
import { simulate } from "./simulate.js";

export interface ExploreOptions<S extends Shape, P, M extends Methods> {
  params: P;
  /** One argument generator per method. Methods without one are left out. */
  calls: { [K in keyof M]?: M[K] extends Method<any, infer A, any> ? (rand: () => number) => A : never };
  /** What must be true of the settled state, whatever was called. */
  rule?: (s: View<S, "settled">) => boolean;
  /** Runs per pair (default 200). */
  pairs?: number;
  /** Simulated runs that check `rule` (default 20). */
  runs?: number;
  seed?: number;
}

export interface CallRecord {
  method: string;
  args: unknown;
  /** Where it ran, and `answer` what it said. */
  at: string;
  answer?: unknown;
}

export interface Finding {
  /**
   * "state": the joined state is one that neither order gives, so an update is lost or a decision was wrong.
   * "rule":  the settled state breaks `rule`.
   * "answer": the state is fine, but a caller was told something that neither order gives. Normal for a merge that reports a `peek()`.
   */
  kind: "state" | "rule" | "answer";
  /** The two methods, or the ones in the shortest failing run. */
  methods: string[];
  why: string;
  /** The calls that led here, shortened. The last two of a pair ran without seeing each other. */
  calls: CallRecord[];
  state: unknown;
}

export interface Exploration {
  /** No "state" and no "rule" finding. */
  ok: boolean;
  failures: Finding[];
  /** "answer" findings: read them, and decide whether the callers can live with it. */
  notes: Finding[];
  /** Methods that leave another state when they run twice with the same arguments. A caller that retries needs a key. */
  needKey: string[];
  /** The failures in words, for an assertion message. */
  report: string;
}

/** For people: `inspect` can print whatever state can hold. */
const show = (v: unknown) => inspect(v, { depth: 6, breakLength: Infinity });

/** The plain content of a settled view, with orders that mean nothing taken out. */
export function contents(def: Elastic, s: any): Record<string, unknown> {
  const value = (kind: string, h: any): unknown => {
    if (kind.startsWith("each(")) return new Map([...h.entries()].map(([k, x]: any) => [k, value(kind.slice(5, -1), x)]));
    if (kind === "table") return new Map(h.entries());
    if (kind === "log") return h.value().map((x: unknown) => encode(x)).sort();
    return h.value();
  };
  return detach(Object.fromEntries(Object.entries(def.state as Record<string, Kind>).map(([f, k]) => [f, value(k.kind, s[f])])), false);
}

interface Step {
  method: string;
  args: unknown;
  copy: "A" | "B";
}

/** Two copies and a leader, by hand: they see each other's writes only when `sync` says so. */
class Bench {
  private nodes: Record<string, { state: any; news: any[] }>;
  private tokens: Record<string, Map<string, Tokens>> = { leader: new Map(), A: new Map(), B: new Map() };
  private minted = new Map<string, number>();
  private puts: [string, number][] = [];
  private seq = 0;

  constructor(
    private def: Elastic,
    private schema: Schema,
    first: { delta: unknown; puts: ReadonlyMap<string, number> },
  ) {
    const start = () => ({ state: first.delta === undefined ? def.core.state() : this.schema.join(def.core.state(), clone(first.delta)), news: [] });
    this.nodes = { leader: start(), A: start(), B: start() };
    this.puts.push(...first.puts);
    this.sync();
  }

  /** Everybody hears everything, and every node gets a share of what is new in stock. */
  sync() {
    for (const [from, n] of Object.entries(this.nodes)) {
      for (const d of n.news.splice(0)) for (const [to, m] of Object.entries(this.nodes)) if (to !== from) m.state = this.schema.join(m.state, clone(d));
    }
    for (const [pool, n] of this.puts.splice(0)) {
      const lo = this.minted.get(pool) ?? 0;
      this.minted.set(pool, lo + n);
      const third = Math.floor(n / 3);
      this.share("A", pool).add([lo, lo + third]);
      this.share("B", pool).add([lo + third, lo + 2 * third]);
      this.share("leader", pool).add([lo + 2 * third, lo + n]);
    }
  }

  private share(node: string, pool: string): Tokens {
    let t = this.tokens[node]!.get(pool);
    if (!t) this.tokens[node]!.set(pool, (t = new Tokens()));
    return t;
  }

  run(step: Step, now: number): CallRecord {
    const { core } = this.def;
    const at = core.classOf(step.method) === "exclusive" ? "leader" : step.copy;
    if (core.fresh.has(step.method)) this.sync();
    const node = this.nodes[at]!;
    // Its own units first, then the leader's, then the other copy's: the runtime moves them as needed.
    const order = (pool: string) => [...new Set([at, "leader", "A", "B"])].map((n) => this.share(n, pool));
    const all = (pool: string) => {
      const t = new Tokens();
      t.ranges = order(pool).flatMap((o) => o.ranges.map(([lo, hi]): Range => [lo, hi])); // in this order, which is how they are taken below
      return t;
    };
    const count = (pool: string) => order(pool).reduce((n, t) => n + t.count, 0);
    const till = new Till(
      {
        count,
        peek: (pool, n, skip) => all(pool).peek(n, skip),
        room: () => Number.MAX_SAFE_INTEGER,
        leased: () => true,
      },
      { get: () => 0 }, // every unit there is, is in reach
    );
    const record: CallRecord = { method: step.method, args: step.args, at };
    try {
      const out = core.write(step.method, node.state, clone(step.args), { region: at, replica: at, origin: at, now, seq: ++this.seq }, till);
      const delta: any = out.delta === undefined ? undefined : detach(out.delta);
      record.answer = detach(out.result, false);
      if (delta !== undefined) {
        node.state = this.schema.join(node.state, delta);
        node.news.push(clone(delta));
      }
      for (const [pool, n] of till.taken) {
        let left = n;
        for (const t of order(pool)) left -= t.take(left).reduce((x, [lo, hi]) => x + hi - lo, 0);
      }
      this.puts.push(...till.puts);
    } catch (e) {
      record.answer = `threw: ${(e as Error).message}`;
    } finally {
      till.close();
    }
    return record;
  }

  state() {
    return this.nodes.leader!.state;
  }
}

export async function explore<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, opts: ExploreOptions<S, P, M>): Promise<Exploration> {
  const schema = new Schema(def.core);
  const first = firstState(schema, opts.params);
  const gens = opts.calls as Record<string, ((rand: Rand) => unknown) | undefined>;
  const writes = Object.keys(gens).filter((m) => gens[m] && def.core.classOf(m) !== "read");
  for (const m of Object.keys(gens)) if (!def.core.classOf(m)) throw new Error(`${def.name} has no method ${m}`);
  const rand = seeded(opts.seed ?? 1);
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const step = (method = pick(writes)): Step => ({ method, args: gens[method]!(rand), copy: rand() < 0.5 ? "A" : "B" });
  const breaks = (s: View<S, "settled">) => opts.rule !== undefined && !opts.rule(s);

  /** Play `before` in full view of everybody, then `f`. */
  const play = (before: Step[], f: (b: Bench, now: number) => CallRecord[]) => {
    const b = new Bench(def, schema, first);
    const calls = before.map((s, i) => {
      const r = b.run(s, 1000 + i);
      b.sync();
      return r;
    });
    const last = f(b, 1000 + before.length);
    b.sync();
    const view = settled(def, b.state());
    return { calls: [...calls, ...last], last: last.map((r) => r.answer), view, contents: contents(def, view) };
  };

  /** What is wrong with running `x` and `y` apart after `before`, if anything. */
  const examine = (before: Step[], x: Step, y: Step): Finding | null => {
    const apart = play(before, (b, now) => [b.run(x, now), b.run(y, now + 1)]);
    const found = (kind: Finding["kind"], why: string): Finding => ({ kind, methods: [x.method, y.method], why, calls: apart.calls, state: apart.contents });
    if (breaks(apart.view)) return found("rule", "the settled state breaks the rule");
    const xy = play(before, (b, now) => {
      const a = b.run(x, now);
      b.sync();
      return [a, b.run(y, now + 1)];
    });
    const yx = play(before, (b, now) => {
      const a = b.run(y, now + 1);
      b.sync();
      return [b.run(x, now), a];
    });
    const same = [xy, yx].filter((o) => isDeepStrictEqual(o.contents, apart.contents));
    if (!same.length) return found("state", "the two calls leave a state that neither order gives");
    if (!same.some((o) => isDeepStrictEqual(o.last, apart.last))) return found("answer", "a caller got an answer that neither order gives");
    return null;
  };

  const failures: Finding[] = [];
  const notes: Finding[] = [];
  const needKey = new Set<string>();
  writes.forEach((m, i) => {
    for (const n of writes.slice(i)) {
      if (def.core.classOf(m) === "exclusive" && def.core.classOf(n) === "exclusive") continue; // the leader runs them one after the other
      const seen = new Set<string>();
      for (let k = 0; k < (opts.pairs ?? 200); k++) {
        let before = Array.from({ length: Math.floor(rand() * 6) }, () => step());
        const [x, y] = [{ ...step(m), copy: "A" as const }, { ...step(n), copy: "B" as const }];
        let bad = examine(before, x, y);
        if (!bad || seen.has(bad.kind)) continue;
        seen.add(bad.kind);
        // Leave out whatever is not needed to show it.
        for (let j = before.length - 1; j >= 0; j--) {
          const fewer = before.filter((_, q) => q !== j);
          const still = examine(fewer, x, y);
          if (still?.kind === bad.kind) [before, bad] = [fewer, still];
        }
        (bad.kind === "answer" ? notes : failures).push(bad);
      }
    }
  });
  for (const m of writes) {
    for (let k = 0; k < 50 && !needKey.has(m); k++) {
      const before = Array.from({ length: Math.floor(rand() * 4) }, () => step());
      const x = step(m);
      const once = play(before, (b, now) => [b.run(x, now)]);
      const twice = play(before, (b, now) => {
        const a = b.run(x, now);
        b.sync();
        return [a, b.run({ ...x, copy: x.copy === "A" ? "B" : "A" }, now)];
      });
      if (!isDeepStrictEqual(once.contents, twice.contents)) needKey.add(m);
    }
  }

  if (opts.rule && writes.length) {
    for (let run = 0; run < (opts.runs ?? 20); run++) {
      const seed = (opts.seed ?? 1) * 1000 + run;
      let plan = Array.from({ length: 15 }, () => ({ ...step(), region: Math.floor(rand() * 1000), together: rand() < 0.7 }));
      let bad = await simulated(def, opts.params, plan, seed, breaks);
      if (!bad) continue;
      for (let j = plan.length - 1; j >= 0; j--) {
        const fewer = plan.filter((_, q) => q !== j);
        const still = await simulated(def, opts.params, fewer, seed, breaks);
        if (still) [plan, bad] = [fewer, still];
      }
      failures.push(bad);
      break;
    }
  }

  const describe = (f: Finding) =>
    [`${f.methods.join(" + ")}: ${f.why}`, ...f.calls.map((c) => `  ${c.at}: ${c.method}(${show(c.args)}) -> ${show(c.answer)}`)].join("\n");
  return { ok: failures.length === 0, failures, notes, needKey: [...needKey], report: failures.map(describe).join("\n\n") };
}

/** One random run on the simulator. Returns a finding if the settled state breaks the rule. */
async function simulated<S extends Shape>(def: Elastic<S, any, any>, params: unknown, plan: (Step & { region: number; together: boolean })[], seed: number, breaks: (s: View<S, "settled">) => boolean): Promise<Finding | null> {
  const w = simulate(def, { seed });
  await w.create("x", params);
  const calls: CallRecord[] = [];
  let open: Promise<void>[] = [];
  for (const p of plan) {
    const region = w.regions[p.region % w.regions.length]!;
    const record: CallRecord = { method: p.method, args: p.args, at: region };
    calls.push(record);
    open.push(
      (w.get("x", { region }) as unknown as Record<string, (a: unknown) => Promise<unknown>>)[p.method]!(p.args).then(
        (v) => void (record.answer = v),
        (e) => void (record.answer = `threw: ${e.message}`),
      ),
    );
    if (!p.together) await Promise.all(open.splice(0));
  }
  await Promise.all(open);
  await w.settle();
  const state = await w.exact("x");
  return breaks(state) ? { kind: "rule", methods: [...new Set(calls.map((c) => c.method))], why: `the settled state breaks the rule (simulated, seed ${seed})`, calls, state: contents(def, state) } : null;
}
