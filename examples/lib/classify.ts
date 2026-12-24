/**
 * Property tests for elastic objects.
 *
 *  checkJoin      is `join` commutative, associative and idempotent, and does
 *                 it leave `from` alone and unshared?
 *  classifyOp     which class can a method safely have? Runs it twice from the
 *                 same state, on two replicas, and compares with running the
 *                 two calls one after the other.
 *  reachableStates  sample states made by running the object's own ops on
 *                 several replicas and joining them at random.
 *
 * These are tests, not proofs: "merge" means no counterexample was found. Use
 * small argument pools so that calls collide (same task, same user), or the
 * interesting counterexamples never come up.
 */
import { isDeepStrictEqual as eq } from "node:util";
import { type Rand, seeded } from "../../runtime/src/core/clock.js";
import type { ElasticDef } from "../../runtime/src/core/define.js";

export type ArgGen = Record<string, (rand: Rand) => unknown>;
type Raw = { result: unknown; delta: any; minted: number };

const clone = structuredClone;
const pick = <T>(xs: T[], r: Rand) => xs[Math.floor(r() * xs.length)]!;

export interface JoinReport {
  ok: boolean;
  failures: { law: "commutative" | "associative" | "idempotent" | "mutates-from" | "aliases-from"; example: unknown }[];
}

/** `eq` is structural equality ignoring key order. Reports the first failure of each law. */
export function checkJoin<S>(join: (into: S, from: S) => S, states: S[], opts: { trials?: number; seed?: number } = {}): JoinReport {
  const rand = seeded(opts.seed ?? 1);
  const failures = new Map<string, JoinReport["failures"][number]>();
  const fail = (law: JoinReport["failures"][number]["law"], example: unknown) => {
    if (!failures.has(law)) failures.set(law, { law, example });
  };
  const j = (a: S, b: S) => join(clone(a), clone(b));
  for (let i = 0; i < (opts.trials ?? 300); i++) {
    const [a, b, c] = [pick(states, rand), pick(states, rand), pick(states, rand)];
    const ab = j(a, b);
    if (!eq(ab, j(b, a))) fail("commutative", { a, b, ab, ba: j(b, a) });
    if (!eq(j(ab, c), j(a, j(b, c)))) fail("associative", { a, b, c });
    if (!eq(j(a, a), a) || !eq(j(ab, b), ab)) fail("idempotent", { a, aa: j(a, a) });
    const from = clone(b);
    const into = join(clone(a), from);
    if (!eq(from, b)) fail("mutates-from", { a, b });
    else {
      join(into, clone(c));
      if (!eq(from, b)) fail("aliases-from", { a, b, c });
    }
  }
  return { ok: failures.size === 0, failures: [...failures.values()] };
}

/** Run one declared method on `s` without applying it, whatever its class. */
function run(def: ElasticDef, op: string, s: unknown, args: any, who: number, tokenBase: number): Raw {
  const ctx = { region: `r${who}`, replica: `replica${who}`, origin: `r${who}`, now: 1000, seq: 1_000_000 + who, stalenessMs: 0, sinceSyncMs: 0 };
  let minted = 0;
  if (def.read?.[op]) return { result: def.read[op]!(s, args, ctx), delta: undefined, minted };
  if (def.merge?.[op]) return { result: null, delta: def.merge[op]!(s, args, ctx), minted };
  if (def.exclusive?.[op]) {
    const r = def.exclusive[op]!(s, args, { ...ctx, mint: (n) => void (minted += n) });
    return { result: r.result, delta: r.delta, minted };
  }
  const e = def.escrow!.ops[op]!;
  const n = typeof e.take === "function" ? e.take(args) : (e.take ?? 1);
  const r = e.apply(s, args, Array.from({ length: n }, (_, i) => tokenBase + i), ctx);
  return { result: r.result, delta: r.delta, minted };
}

export interface Verdict {
  op: string;
  declared: string;
  /** The weakest class for which no counterexample was found. */
  suggested: "read" | "merge" | "coordinate" | "escrow";
  /** Does calling it twice with the same arguments leave the same state as once? If not, a client retry double counts. */
  retrySafe: boolean;
  mutatesState: boolean;
  why: string;
  example?: unknown;
}

export function classifyOp(def: ElasticDef, op: string, states: unknown[], args: (r: Rand) => unknown, opts: { trials?: number; seed?: number } = {}): Verdict {
  const rand = seeded(opts.seed ?? 7);
  const declared = def.classOf(op)!;
  const apply = (s: unknown, r: Raw) => (r.delta === undefined ? clone(s) : def.join(clone(s) as any, clone(r.delta)));
  let writes = false;
  let mints = false;
  let mutatesState = false;
  let retrySafe = true;
  let conflict: { why: string; example: unknown } | undefined;

  for (let i = 0; i < (opts.trials ?? 400); i++) {
    const s = pick(states, rand);
    const [x, y] = [args(rand), args(rand)];
    const before = clone(s);
    const probe = clone(s);
    const a = run(def, op, probe, x, 1, 5000);
    if (!eq(probe, before)) mutatesState = true;
    if (a.delta !== undefined) writes = true;
    if (a.minted) mints = true;
    const afterA = apply(s, a);

    // The same call again, landing on another replica that has seen the first.
    const again = run(def, op, clone(afterA), x, 2, 6000);
    if (!eq(apply(afterA, again), afterA) || again.minted) retrySafe = false;

    // Two calls that do not see each other, joined afterwards ...
    const b = run(def, op, clone(s), y, 2, 6000);
    const concurrent = apply(afterA, b);
    // ... must match running them in order, in both orders, results included.
    const bAfterA = run(def, op, clone(afterA), y, 2, 6000);
    const aAfterB = run(def, op, clone(apply(s, b)), x, 1, 5000);
    if (conflict) continue;
    if (!eq(b.result, bAfterA.result) || !eq(a.result, aAfterB.result)) {
      conflict = { why: "two concurrent calls get answers that no serial order gives", example: { args: [x, y], concurrent: [a.result, b.result], inOrder: [a.result, bAfterA.result] } };
    } else if (!eq(concurrent, apply(afterA, bAfterA)) || !eq(concurrent, apply(apply(s, b), aAfterB))) {
      conflict = { why: "joining two concurrent calls loses or changes an update", example: { args: [x, y] } };
    }
  }

  const base = { op, declared, retrySafe, mutatesState };
  if (declared === "escrow") return { ...base, suggested: "escrow", why: conflict ? `needs disjoint tokens, and also: ${conflict.why}` : "commutes once its tokens are disjoint", example: conflict?.example };
  if (!writes && !mints) return { ...base, suggested: "read", why: "never returned a delta" };
  if (mints) return { ...base, suggested: "coordinate", why: "mints escrow tokens, which only the leader can do" };
  if (conflict) return { ...base, suggested: "coordinate", ...conflict };
  return { ...base, suggested: "merge", why: "no counterexample: concurrent and serial runs agree" };
}

/** States an object can really be in: random ops on `replicas` copies (exclusive ops on copy 0 only), joined at random. */
export function reachableStates<S>(def: ElasticDef<S>, params: unknown, gen: ArgGen, opts: { seed?: number; steps?: number; replicas?: number } = {}): S[] {
  const rand = seeded(opts.seed ?? 3);
  const n = opts.replicas ?? 3;
  const init = def.init ? def.join(def.state(), def.init(params)) : def.state();
  const copies = Array.from({ length: n }, () => clone(init));
  const ops = Object.keys(gen).filter((op) => def.classOf(op) !== "read");
  const out: S[] = [clone(init)];
  let token = 0;
  let seq = 0;
  for (let i = 0; i < (opts.steps ?? 120); i++) {
    const op = pick(ops, rand);
    const who = def.classOf(op) === "exclusive" ? 0 : Math.floor(rand() * n);
    const s = copies[who]!;
    const ctx = { region: `r${who}`, replica: `c${who}`, origin: `r${who}`, now: 10 * i, stalenessMs: 0, sinceSyncMs: 0 };
    const args: any = gen[op]!(rand);
    let delta: S | undefined;
    if (def.merge?.[op]) delta = def.merge[op]!(s, args, ctx);
    else if (def.exclusive?.[op]) delta = def.exclusive[op]!(s, args, { ...ctx, seq: ++seq, mint: () => {} }).delta;
    else {
      const e = def.escrow!.ops[op]!;
      const k = typeof e.take === "function" ? e.take(args) : (e.take ?? 1);
      delta = e.apply(s, args, Array.from({ length: k }, () => token++), ctx).delta;
    }
    if (delta !== undefined) copies[who] = def.join(s, clone(delta));
    if (rand() < 0.3) {
      const to = Math.floor(rand() * n);
      copies[to] = def.join(copies[to]!, clone(pick(copies, rand)));
    }
    out.push(clone(copies[who]!));
  }
  return out;
}

export function classify(def: ElasticDef, params: unknown, gen: ArgGen, opts: { seed?: number; trials?: number } = {}) {
  const states = reachableStates(def, params, gen, opts);
  return { join: checkJoin(def.join, states, opts), ops: Object.keys(gen).map((op) => classifyOp(def, op, states, gen[op]!, opts)) };
}
