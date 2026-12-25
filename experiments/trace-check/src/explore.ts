/**
 * Does the port follow the same rules as the Blood model? Visit every state of small
 * worlds and compare with what the Blood explorer counts: states, edges, depth, and for
 * each kind of step in how many states it is allowed (`results/blood-counts.txt`).
 */
import { readFileSync } from "node:fs";
import { type Act, type Model, type World, brokenBy, copy, keyOf, model, next, offered, start } from "./model.js";

export const SCENARIOS: Record<string, Model> = {
  writes2: model(),
  writes2stale: model({ bug: "StaleSync" }),
  writes3: model({ gens: [1, 2, 3], calls: 1, rows: 3, runs: [1, 1, 1] }),
  writes3x2: model({ gens: [1, 2, 3], calls: 2, rows: 4, runs: [1, 1, 1] }),
  rivals: model({ calls: 1, rows: 3, runs: [1, 1, 1] }),
  rivals2: model({ calls: 2, rows: 3, runs: [1, 1, 1] }),
  reads: model({ reads: true, calls: 1, rows: 3, runs: [1, 1] }),
  reads2: model({ reads: true, calls: 1, rows: 3 }),
  "says-no": model({ bug: "SaysNo", runs: [1, 1] }),
};

/** What the recorded runs do and the Blood model does not: `Model.reuse`. Run by name: `reuse`, `reuse2`. */
const MORE: Record<string, Model> = {
  reuse: model({ reuse: true, old: 9, calls: 1, rows: 2, runs: [2, 1] }),
  reuse2: model({ reuse: true, old: 9, calls: 1, rows: 2, runs: [1, 2] }),
};

/** Breadth first, so the first way to a state is a shortest one. */
export function explore(m: Model, visit?: (w: World, key: string, acts: { a: Act; to: string; fresh: boolean }[], depth: number) => void) {
  const s0 = start(m);
  const seen = new Map<string, number>([[keyOf(m, s0), 0]]);
  let level: [World, string][] = [[s0, keyOf(m, s0)]];
  const count: Record<string, number> = {};
  let [edges, depth] = [0, 0];
  for (;;) {
    const later: [World, string][] = [];
    const before = edges;
    for (const [w, key] of level) {
      const acts: { a: Act; to: string; fresh: boolean }[] = [];
      for (const a of offered(m, w)) {
        const x = copy(w);
        if (next(m, x, a)) continue;
        const to = keyOf(m, x);
        if (to === key) continue;
        edges++;
        count[a[0]] = (count[a[0]] ?? 0) + 1;
        const fresh = !seen.has(to);
        acts.push({ a, to, fresh });
        if (!fresh) continue;
        seen.set(to, depth + 1);
        const why = brokenBy(m, x);
        if (why) return { why, steps: depth + 1, states: seen.size, edges, depth, count };
        later.push([x, to]);
      }
      visit?.(w, key, acts, depth);
    }
    // Blood counts the depth of the last edge, also if it leads to a state that is known.
    if (edges > before) depth++;
    if (!later.length) return { why: "", steps: 0, states: seen.size, edges, depth, count };
    level = later;
  }
}

if (/explore\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  const blood = new Map<string, string>();
  let name = "";
  for (const line of readFileSync(new URL("../results/blood-counts.txt", import.meta.url), "utf8").replaceAll("Act.", "").split("\n")) {
    if (/^\S/.test(line)) blood.set((name = line.split(" ")[0]), line.slice(name.length + 1));
    else if (line.trim()) blood.set(`${name} ${line.trim().split(" ")[0]}`, line.trim().split(" ")[1]);
  }
  let bad = 0;
  const only = process.argv.slice(2);
  for (const [s, m] of Object.entries(SCENARIOS)) {
    if (only.length && !only.includes(s)) continue;
    const r = explore(m);
    const mine = r.why ? `violated steps=${r.steps}` : `proved states=${r.states} edges=${r.edges} depth=${r.depth}`;
    const theirs = blood.get(s) ?? "not run";
    const kinds = r.why ? [] : [...blood.keys()].filter((k) => k.startsWith(`${s} `)).map((k) => k.slice(s.length + 1));
    const off = r.why ? [] : [...new Set([...kinds, ...Object.keys(r.count)])].filter((k) => String(r.count[k] ?? 0) !== (blood.get(`${s} ${k}`) ?? "0"));
    const ok = theirs.startsWith(mine) && !off.length;
    if (!ok) bad++;
    console.log(`${ok ? "same     " : "DIFFERENT"} ${s}: ${mine}${ok ? `, ${kinds.length} kinds of steps` : `; Blood: ${theirs}; ${off.map((k) => `${k} ${r.count[k] ?? 0}/${blood.get(`${s} ${k}`) ?? 0}`).join(", ")}`}`);
  }
  for (const s of only) if (MORE[s]) {
    const r = explore(MORE[s]);
    console.log(`${s}: ${r.why || "holds"}; ${r.states} states, ${r.edges} edges, depth ${r.depth}; ${JSON.stringify(r.count)}`);
  }
  process.exitCode = bad ? 1 : 0;
}
