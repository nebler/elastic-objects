/**
 * The conflict table of one object.
 *
 * It walks the states that short runs can reach (breadth first, over small
 * pools of arguments), and at each one tries every two calls apart. If all
 * states up to the depth fit in the budget the walk is exhaustive for those
 * pools; `cut` says when it is not.
 *
 * Two calls CONFLICT if, run apart, they can
 *   split  leave copies that differ for ever (a tie between two revisions)
 *   lost   leave a state that neither order gives
 *   rule   break the object's rule although neither order does
 * Conflicts need order, and only two exclusives are ordered, so both sides
 * must be exclusive. That makes the weakest safe labels unique.
 *
 * Three weaker findings do not decide the class. They are what the author has
 * to judge:
 *   answer a caller got an answer that neither order gives
 *   late   the state is right for some order, but not for the order in which
 *          the calls were acknowledged. `>` first call unseen by the second
 *   order  the two orders leave different states
 */
import { type Call, type Label, Bench, type Node, TICK, same, show, showCall } from "./bench.js";
import { seeded } from "@rt/core/clock.js";
import type { Elastic } from "@rt/index.js";

export interface Subject {
  def: Elastic<any, any, any>;
  params: unknown;
  /** All arguments to try, per method. Methods left out are not checked. */
  calls: Record<string, unknown[]>;
  rule?: (s: any) => boolean;
  /** Let this much time pass, as one more step of a run. */
  ticks?: number[];
  now?: number;
  depth?: number;
  /** Most states to look at. */
  budget?: number;
  /** Runs to begin from, besides the new object, for states that short runs do not reach. */
  from?: Call[][];
  /** How many longer histories to try. */
  branches?: number;
}
export type Kind = "split" | "lost" | "rule" | "answer" | "late" | "order";
export interface Witness {
  before: string[];
  apart: string[];
  state: string;
}
export interface Pair {
  x: string;
  y: string;
  conflict: ("split" | "lost" | "rule")[];
  /** Answers that no order gives. */
  answer: boolean;
  /** y acknowledged, then x runs without having seen it (or the other way round), and the state is not the one of that order. */
  lateState: string[];
  lateAnswer: string[];
  /** The two orders leave different states. */
  order: boolean;
  /** Argument names on which all conflicting calls agree. */
  sameKeys: string[];
  /** Found only when one copy was a call or two ahead: that call, or null. */
  needs: string[] | null;
  witness: Partial<Record<Kind, Witness>>;
}
export interface Table {
  object: string;
  states: number;
  trios: number;
  histories: number;
  /** Methods that needed step 4 to be found. */
  onlyByBranches: string[];
  depth: number;
  cut: boolean;
  /** The rule fails without any copies. */
  ruleFailsInOrder: string[] | null;
  labels: Record<string, Label>;
  derived: Record<string, Label>;
  /** What the handles alone say: writes a register or table (or drops a log) -> exclusive, `value()` of merged data -> sees, writes -> merge. */
  byHandles: Record<string, Label>;
  /** Merged fields that a method looks at with peek, or registers read. */
  looks: Record<string, string[]>;
  pairs: Pair[];
}

function byHandles(b: Bench, kinds: Record<string, string>, m: string): Label {
  const ops = [...b.uses.get(m)!].map((u) => u.split(".") as [string, string]);
  const ordered = (f: string) => kinds[f] === "register" || kinds[f] === "table";
  if (ops.some(([f, op]) => !ordered(f) && (op === "value" || op === "entries"))) return "exclusive+sees";
  if (ops.some(([f, op]) => (ordered(f) && ["set", "delete", "value", "get", "entries"].includes(op)) || op === "dropWhile")) {
    // value()/get() of a register can be a peek; only a write forces the leader.
    if (ops.some(([f, op]) => op === "dropWhile" || (ordered(f) && ["set", "delete"].includes(op)))) return "exclusive";
  }
  return ops.some(([, op]) => ["take", "put", "add", "raise", "append"].includes(op)) ? "merge" : "read";
}

export function derive(s: Subject): Table {
  const b = new Bench(s.def, s.params, s.now ?? 1000);
  const all: Call[] = Object.entries(s.calls).flatMap(([method, args]) => args.map((a) => ({ method, args: a })));
  for (const c of all) if (!b.labels[c.method]) throw new Error(`${s.def.name} has no method ${c.method}`);
  const [depth, budget] = [s.depth ?? 4, s.budget ?? 400];

  // 1. The states.
  const key = (n: Node) => show([b.contents(n.state), Object.entries(n.free).map(([p, us]) => [p, us.length]), n.now]);
  const starts = [b.start];
  for (const run of s.from ?? []) starts.push(run.reduce((n, c) => (c.method === TICK ? { ...n, now: n.now + c.args, path: [...n.path, c] } : b.after(n, c, b.run(n, c, "A"), "A")), b.start));
  const seen = new Set(starts.map(key));
  let states = starts;
  let layer = starts;
  let cut = false;
  const writes = new Set<string>();
  let ruleFailsInOrder: string[] | null = s.rule && !s.rule(b.view(b.start.state)) ? [] : null;
  for (let d = 0; d < depth && layer.length; d++) {
    const next: Node[] = [];
    for (const n of layer) {
      const steps: Node[] = (s.ticks ?? []).map((ms) => ({ ...n, now: n.now + ms, path: [...n.path, { method: TICK, args: ms }] }));
      for (const c of all) {
        const r = b.run(n, c, "A");
        if (r.delta === undefined) continue;
        writes.add(c.method);
        steps.push(b.after(n, c, r, "A"));
      }
      for (const m of steps) {
        const k = key(m);
        if (seen.has(k)) continue;
        if (states.length + next.length >= budget) {
          cut = true;
          continue;
        }
        seen.add(k);
        next.push(m);
        if (s.rule && !ruleFailsInOrder && !s.rule(b.view(m.state))) ruleFailsInOrder = m.path.map(showCall);
      }
    }
    states = states.concat(next);
    layer = next;
  }

  // 2. The pairs, at every state. Shortest runs come first, so the first witness is a shortest one.
  const pairs = new Map<string, Pair>();
  const keysOf = new Map<string, Set<string>>();
  let trios = 0;
  for (const n of states) {
    for (const [i, x] of all.entries()) {
      for (const y of all.slice(i)) {
        trios++;
        const id = `${x.method}|${y.method}`;
        let p = pairs.get(id);
        if (!p) pairs.set(id, (p = { x: x.method, y: y.method, conflict: [], answer: false, lateState: [], lateAnswer: [], order: false, sameKeys: [], needs: null, witness: {} }));
        const ran = b.trio(n, x, y);
        if (!ran) continue;
        const { apart, apart2, xy, yx, alone } = ran;
        // States that are stored alike read alike, so most need no look inside.
        const raw: any[] = [];
        const inside: any[] = [];
        const look = (t: any) => {
          let k = raw.findIndex((r) => r === t || same(r, t));
          if (k < 0) (k = raw.push(t) - 1), inside.push(undefined);
          return k;
        };
        const at = [apart.state, apart.other, xy.state, yx.state, apart2.state, apart2.other, ...alone].map(look);
        if (raw.length > 1) raw.forEach((t, k) => (inside[k] = b.contents(t)));
        else inside[0] = null;
        const [ca, cb, cxy, cyx, c2, d2, ...calone] = at.map((k) => inside[k]);
        const note = (k: Kind) => {
          p.witness[k] ??= { before: n.path.map(showCall), apart: [`${showCall(x)} -> ${show(apart.answers[0])}`, `${showCall(y)} -> ${show(apart.answers[1])}`], state: show(ca ?? b.contents(apart.state)) };
        };
        const bad: Pair["conflict"] = [];
        if (!same(ca, cb) || !same(c2, d2)) bad.push("split");
        const [mxy, myx] = [same(ca, cxy) || same(cb, cxy), same(ca, cyx) || same(cb, cyx)];
        const myx2 = same(c2, cyx) || same(d2, cyx);
        const quiet = (t: unknown) => calone.some((c) => same(c, t));
        if ((!mxy && !myx && !quiet(ca)) || (!myx2 && !same(c2, cxy) && !same(d2, cxy) && !quiet(c2))) bad.push("lost");
        if (raw.length > 1 && s.rule && s.rule(b.view(xy.state)) && s.rule(b.view(yx.state)) && ![apart.state, apart.other, apart2.state, apart2.other].every((t) => s.rule!(b.view(t)))) bad.push("rule");
        for (const k of bad) {
          if (!p.conflict.includes(k)) p.conflict.push(k);
          note(k);
        }
        if (bad.length && x.args && y.args) {
          const agree = Object.keys(x.args).filter((k) => typeof x.args[k] === "string" && x.args[k] === y.args[k]);
          const had = keysOf.get(id);
          keysOf.set(id, had ? new Set([...had].filter((k) => agree.includes(k))) : new Set(agree));
        } else if (bad.length) keysOf.set(id, new Set());
        if (!same(cxy, cyx)) (p.order = true), note("order");
        if (bad.length) continue;
        const fits = [mxy && same(apart.answers, xy.answers), myx && same(apart.answers, yx.answers)];
        if (!fits[0] && !fits[1]) (p.answer = true), note("answer");
        const late = (first: string, second: string, state: boolean, answers: boolean) => {
          const list = !state ? p.lateState : !answers ? p.lateAnswer : null;
          if (!list) return;
          const w = `${first}>${second}`;
          if (!list.includes(w)) list.push(w);
          if (!state) note("late");
        };
        late(x.method, y.method, mxy, same(apart.answers, xy.answers));
        late(y.method, x.method, myx2, same(apart2.answers, yx.answers));
      }
    }
  }
  // 3. The labels.
  const kinds = s.def.core.kinds as Record<string, string>;
  const methods = Object.keys(s.calls);
  const ordered = new Set<string>();
  for (const p of pairs.values()) if (p.conflict.length) ordered.add(p.x).add(p.y);
  const pairwise = new Set(ordered);

  // 4. Two calls from one common state can miss a mistake: two copies that have
  // heard different things. So let copies run ahead by one or two calls, but only
  // in ways that the labels found so far allow, and raise the labels until nothing fails.
  const writers = all.filter((c) => writes.has(c.method));
  const rand = seeded(7);
  const any = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const legal = (as: Call[], bs: Call[]) => !(as.some((c) => ordered.has(c.method)) && bs.some((c) => ordered.has(c.method)));
  const few = states.slice(0, 40).concat(starts.slice(1));
  let histories = 0;
  const attempt = (n: Node, as: Call[], bs: Call[]) => {
    if (!legal(as, bs)) return;
    histories++;
    [as, bs] = [as.map((c) => ({ ...c })), bs.map((c) => ({ ...c }))]; // `branches` tells calls apart by identity
    let bad = b.branches(n, as, bs, s.rule);
    if (!bad) return;
    for (const list of [as, bs]) for (let k = list.length - 2; k >= 0; k--) {
      const [gone] = list.splice(k, 1);
      const still = b.branches(n, as, bs, s.rule);
      if (still) bad = still;
      else list.splice(k, 0, gone!);
    }
    // Ordering any call of one copy against any of the other rules this history out.
    // Take the two that make the fewest methods exclusive; if equal, the last ones.
    const cost = (p: Call, q: Call) => new Set([p.method, q.method].filter((m) => !ordered.has(m))).size;
    const [x, y] = as.flatMap((p) => bs.map((q) => [p, q] as [Call, Call])).reverse().sort((p, q) => cost(...p) - cost(...q))[0]!.sort((p, q) => methods.indexOf(p.method) - methods.indexOf(q.method));
    ordered.add(x!.method).add(y!.method);
    const p = pairs.get(`${x!.method}|${y!.method}`)!;
    if (!p.conflict.includes(bad.kind)) p.conflict.push(bad.kind);
    p.needs = [...new Set([...as, ...bs].filter((c) => c !== x && c !== y).map((c) => c.method))];
    p.witness[bad.kind] ??= { before: n.path.map(showCall), apart: [`one copy: ${as.map(showCall).join("; ")}`, `the other: ${bs.map(showCall).join("; ")}`, `-> ${bad.answers.map(show).join(", ")}`], state: show(bad.state) };
  };
  if (writers.length) {
    const max = s.branches ?? 1200;
    const every = few.length * writers.length ** 3;
    if (every <= max) for (const n of few) for (const w of writers) for (const x of writers) for (const y of writers) attempt(n, [w, x], [y]);
    else for (let k = 0; k < max; k++) attempt(any(few), [any(writers), any(writers)], [any(writers)]);
    for (let k = 0; k < max / 3; k++) attempt(any(few), [any(writers), any(writers)], [any(writers), any(writers)]);
  }
  for (const [id, p] of pairs) p.sameKeys = [...(keysOf.get(id) ?? [])];
  const list = [...pairs.values()];
  const derived = Object.fromEntries(methods.map((m): [string, Label] => [m, !writes.has(m) ? "read" : ordered.has(m) ? "exclusive" : "merge"]));
  return {
    object: s.def.name, states: states.length, trios, histories, depth, cut, onlyByBranches: [...ordered].filter((m) => !pairwise.has(m)), ruleFailsInOrder,
    labels: Object.fromEntries(methods.map((m) => [m, b.labels[m]!])),
    derived,
    byHandles: Object.fromEntries(methods.map((m) => [m, byHandles(b, kinds, m)])),
    looks: Object.fromEntries(methods.map((m) => [m, [...b.uses.get(m)!].filter((u) => /\.(peek|peekHas|peekSize|peekEntries|value|get|entries)$/.test(u))])),
    pairs: list,
  };
}
