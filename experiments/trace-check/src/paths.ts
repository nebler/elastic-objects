/**
 * Tests from the model: every (state, step) pair of a small world, each reached by a
 * shortest path. A step here is also a message that the vault must refuse, and one that
 * arrives twice and must change nothing.
 */
import { type Act, type Model, type World, brokenBy, copy, keyOf, model, next, offered, start } from "./model.js";

/** What the model says about the last step of a path. */
export type Last = "changes" | "nothing" | "refused";
export interface Path { acts: Act[]; last: Last }

/** `oneInFlight`: the journal has one commit under way, so a second unconfirmed row never exists in the code. */
export const WORLDS: Record<string, Model> = {
  small: model({ calls: 1, rows: 2, runs: [1, 1], oneInFlight: true }),
  restart: model({ calls: 1, rows: 3, runs: [2, 1], oneInFlight: true }),
  calls: model({ calls: 2, rows: 3, runs: [1, 1], oneInFlight: true }),
  rivals: model({ calls: 1, rows: 2, runs: [1, 1, 1], oneInFlight: true }),
  chain: model({ calls: 1, rows: 2, runs: [1, 1, 1], gens: [1, 2, 3], oneInFlight: true }),
  reads: model({ reads: true, calls: 1, rows: 2, runs: [1, 1], oneInFlight: true }),
};

const FENCED = new Set(["the vault has promised as much or more", "somebody else's lease runs", "the vault has promised a higher ballot"]);
const MESSAGES = new Set(["PromiseArrives", "LatePromiseArrives", "WriteArrives", "LateWriteArrives"]);

export function paths(m: Model, maxDepth = Infinity) {
  type Entry = { w: World; from: Entry | null; act: Act | null; depth: number; extended: boolean };
  const root: Entry = { w: start(m), from: null, act: null, depth: 0, extended: false };
  const seen = new Set([keyOf(m, root.w)]);
  const all: Entry[] = [root];
  const loose: { at: Entry; act: Act; last: Last }[] = [];
  let edges = 0;
  for (let i = 0; i < all.length; i++) {
    const e = all[i];
    if (e.depth >= maxDepth) continue;
    const key = keyOf(m, e.w);
    for (const act of offered(m, e.w)) {
      const w = copy(e.w);
      const why = next(m, w, act);
      const message = MESSAGES.has(act[0]);
      if (why) {
        if (message && FENCED.has(why)) edges++, loose.push({ at: e, act, last: "refused" });
        continue;
      }
      const to = keyOf(m, w);
      if (to === key) {
        if (message) edges++, loose.push({ at: e, act, last: "nothing" });
        continue;
      }
      edges++;
      if (brokenBy(m, w)) throw new Error(`the model itself is broken: ${brokenBy(m, w)}`);
      if (seen.has(to)) loose.push({ at: e, act, last: "changes" });
      else seen.add(to), all.push({ w, from: e, act, depth: e.depth + 1, extended: false });
    }
  }
  const way = (e: Entry): Act[] => (e.from ? [...way(e.from), e.act!] : []);
  for (const e of all) if (e.from) e.from.extended = true;
  for (const l of loose) l.at.extended = true;
  // A state that some longer path passes through needs no test of its own.
  const out: Path[] = loose.map((l) => ({ acts: [...way(l.at), l.act], last: l.last }));
  for (const e of all) if (!e.extended && e.from) out.push({ acts: way(e), last: "changes" });
  return { states: all.length, edges, paths: out };
}

/** A fixed choice of `n`, spread by a seeded shuffle. */
export function sample<T>(xs: T[], n: number, seed = 1): T[] {
  if (xs.length <= n) return xs;
  let x = seed;
  const rand = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0), x / 2 ** 32);
  const a = xs.slice();
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rand() * (a.length - i));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

if (/paths\.(ts|mjs)$/.test(process.argv[1] ?? "")) for (const [k, m] of Object.entries(WORLDS)) {
  const r = paths(m);
  const by: Record<string, number> = {};
  for (const p of r.paths) by[p.last] = (by[p.last] ?? 0) + 1;
  console.log(k, r.states, "states", r.edges, "edges", r.paths.length, "paths", JSON.stringify(by), "longest", Math.max(...r.paths.map((p) => p.acts.length)));
}
