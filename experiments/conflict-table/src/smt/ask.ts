/** The questions, for any encoded object. "sat" is a counterexample; "unsat" holds for every state and all arguments. */
import { type ObjectEnc, type Out, type T, Z, and, ite, not, num, or } from "./fields.js";

type S = Record<string, any>;
export const apply = (o: ObjectEnc, s: S, d: Record<string, any>): S => Object.fromEntries(Object.entries(o.fields).map(([f, k]) => [f, d[f] === undefined ? s[f] : k.apply(s[f], d[f])]));
export const equal = (o: ObjectEnc, a: S, b: S): T => and(...Object.entries(o.fields).map(([f, k]) => k.eq(a[f], b[f])));
export interface Step {
  m: string;
  a: Record<string, T>;
  serial: T;
  now: T;
}
export const step = (o: ObjectEnc, m: string, name: string): Step => ({
  m, serial: Z.Int.const(`${name}.serial`), now: Z.Int.const(`${name}.now`),
  a: Object.fromEntries(o.methods[m]!.args.map((k) => [k, Z.Int.const(`${name}.${k}`)])),
});
const run = (o: ObjectEnc, s: S, c: Step, pool: Record<string, T>): Out => o.methods[c.m]!.run(s, c.a, { pool, serial: c.serial, now: c.now });
const stock = (o: ObjectEnc, s: S) => Object.fromEntries(o.pools.map((p) => [p, s[p]]));

export interface Answer {
  verdict: "conflict" | "proved" | "unknown";
  kinds: string[];
  order?: boolean;
  example?: string;
}

/**
 * Two copies part at `s`. A takes old units first; B finds what is left of them, and nothing that A has put.
 * `one` and `two` are what they agree on afterwards, joined with A first and with B first.
 */
export function part(o: ObjectEnc, s: S, A: Step[], B: Step[]) {
  const side = (calls: Step[], old: Record<string, T>) => {
    let own = s;
    let pool = old;
    const ds: Record<string, any>[] = [];
    const quiet: T[] = [];
    const answers: T[][] = [];
    for (const c of calls) {
      const r = run(o, own, c, pool);
      const next = apply(o, own, r.d);
      quiet.push(equal(o, own, next));
      pool = Object.fromEntries(o.pools.map((p) => [p, r.d[p] ? pool[p].sub(r.d[p].take).add(r.d[p].put) : pool[p]]));
      ds.push(r.d);
      answers.push(r.answer);
      own = next;
    }
    const used = (p: string) => ds.reduce((n, d) => (d[p] ? n.add(d[p].take) : n), num(0));
    const left = Object.fromEntries(o.pools.map((p) => [p, ite(used(p).ge(old[p]), 0, old[p].sub(used(p)))]));
    return { own, ds, quiet, left, answers };
  };
  const a = side(A, stock(o, s));
  const b = side(B, a.left);
  const joined = (x: typeof a, y: typeof a): S => Object.fromEntries(Object.entries(o.fields).map(([f, k]) => [f, k.join(s[f], x.own[f], y.own[f], x.ds.map((d) => d[f]), y.ds.map((d) => d[f]))]));
  return { a, b, one: joined(a, b), two: joined(b, a) };
}

/** Copy A runs `as`, copy B runs `bs`, from one common state. The same three questions as in src/derive.ts. */
export async function apart(o: ObjectEnc, as: string[], bs: string[], timeout = 20_000): Promise<Answer> {
  const s: S = Object.fromEntries(Object.entries(o.fields).map(([f, k]) => [f, k.fresh(f)]));
  const A = as.map((m, i) => step(o, m, `a${i}`));
  const B = bs.map((m, i) => step(o, m, `b${i}`));
  const all = [...A, ...B];
  const given: T[] = [o.rule(s), o.shape(s)];
  for (const [i, c] of all.entries()) {
    given.push(o.methods[c.m]!.given?.(c.a) ?? Z.Bool.val(true), c.now.ge(0));
    if (i) given.push(c.now.ge(all[i - 1]!.now));
    if (o.unused) given.push(o.unused(s, c.serial), ...all.slice(0, i).map((d) => c.serial.neq(d.serial)));
  }

  const { a, b, one, two } = part(o, s, A, B);

  // Every order that keeps each copy's own order. A call that left no trace may be left out.
  const ends: { s: S; when: T; full: boolean }[] = [];
  const go = (at: S, i: number, j: number, when: T[], full: boolean) => {
    if (i === A.length && j === B.length) return void ends.push({ s: at, when: and(...when), full });
    if (i < A.length) {
      go(apply(o, at, run(o, at, A[i]!, stock(o, at)).d), i + 1, j, when, full);
      if (o.pools.length) go(at, i + 1, j, [...when, a.quiet[i]!], false);
    }
    if (j < B.length) {
      go(apply(o, at, run(o, at, B[j]!, stock(o, at)).d), i, j + 1, when, full);
      if (o.pools.length) go(at, i, j + 1, [...when, b.quiet[j]!], false);
    }
  };
  go(s, 0, 0, [], true);
  const fits = (x: S) => or(...ends.map((e) => and(e.when, equal(o, x, e.s))));
  const full = ends.filter((e) => e.full);

  const ask = async (...wrong: T[]) => {
    const z = new Z.Solver();
    z.set("timeout", timeout);
    z.add(...given, ...wrong);
    const r = (await z.check()) as string;
    if (r !== "sat") return { r };
    const m = z.model();
    const val = (t: T) => m.eval(t, true).toString();
    return { r, example: all.map((c) => `${c.m}(${Object.entries(c.a).map(([k, v]) => `${k} ${val(v)}`).join(", ")})`).join(" | ") + (o.pools.length ? ` with ${o.pools.map((p) => `${val(s[p])} in ${p}`).join(", ")}` : "") };
  };
  const kinds: string[] = [];
  let example: string | undefined;
  let unknown = false;
  const questions: [string, T[]][] = [
    ["split", [not(equal(o, one, two))]],
    ["lost", [not(fits(one)), not(fits(two))]],
    ["rule", [...full.map((e) => o.rule(e.s)), not(and(o.rule(one), o.rule(two)))]],
  ];
  for (const [k, wrong] of questions) {
    const x = await ask(...wrong);
    if (x.r === "sat") kinds.push(k), (example ??= x.example);
    if (x.r === "unknown") unknown = true;
  }
  const order = all.length === 2 ? (await ask(not(equal(o, full[0]!.s, full[1]!.s)))).r === "sat" : undefined;
  return { verdict: kinds.length ? "conflict" : unknown ? "unknown" : "proved", kinds, order, example };
}

/** Does every method keep the rule and the shape, alone and from any state that has them? */
export async function keepsRule(o: ObjectEnc, m: string): Promise<string> {
  const s: S = Object.fromEntries(Object.entries(o.fields).map(([f, k]) => [f, k.fresh(f)]));
  const c = step(o, m, "a0");
  const t = apply(o, s, run(o, s, c, stock(o, s)).d);
  const z = new Z.Solver();
  z.set("timeout", 20_000);
  z.add(o.rule(s), o.shape(s), c.now.ge(0), o.methods[m]!.given?.(c.a) ?? Z.Bool.val(true), not(and(o.rule(t), o.shape(t))));
  const r = (await z.check()) as string;
  return r === "unsat" ? "kept" : r === "sat" ? "BROKEN" : "unknown";
}
