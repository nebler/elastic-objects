/**
 * npm run table        writes results/methods.csv, conflicts.csv, judgement.csv and summary.json
 *
 * Three processes share the objects. Counts are exact and repeatable: no clock and no unseeded random number.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Label } from "./bench.js";
import { type Table, derive } from "./derive.js";
import { type Named, SUBJECTS } from "./subjects.js";
import { VARIANTS } from "./variants.js";
import { WHY } from "./why.js";

const PARTS = 3;
const rank: Record<Label, number> = { read: 0, merge: 1, exclusive: 2, "exclusive+sees": 3 };
type Row = Omit<Named, "def" | "rule" | "calls" | "params"> & { t: Table };

if (process.argv[2] === "part") {
  const k = Number(process.argv[3]);
  const out: Row[] = [];
  // The slowest first, so that each process gets its share of them.
  const weight = (s: Named) => (s.budget ?? 60) * Object.values(s.calls).flat().length ** 2;
  for (const [i, s] of [...SUBJECTS, ...VARIANTS].sort((a, b) => weight(b) - weight(a)).entries()) if (i % PARTS === k) out.push({ id: s.id, file: s.file, ruleBy: s.ruleBy, wrong: s.wrong, t: derive(s) });
  process.stdout.write(JSON.stringify(out));
} else {
  const parts = await Promise.all(
    Array.from({ length: PARTS }, (_, k) => new Promise<Row[]>((ok, no) => {
      const p = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "part", String(k)], { stdio: ["ignore", "pipe", "inherit"] });
      let text = "";
      p.stdout.on("data", (d) => (text += d));
      p.on("close", (code) => (code ? no(new Error(`part ${k} failed`)) : ok(JSON.parse(text))));
    })),
  );
  const order = [...SUBJECTS, ...VARIANTS].map((s) => s.id);
  const all = parts.flat().sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  // The allowance ran twice, with and without a refill. One object: the stricter answer counts.
  const refill = all.find((r) => r.id === "Allowance, with refill")!;
  const plain = all.find((r) => r.id === "Allowance")!;
  for (const m of Object.keys(plain.t.derived)) if (rank[refill.t.derived[m]!] > rank[plain.t.derived[m]!]) plain.t.derived[m] = refill.t.derived[m]!;
  plain.t.pairs = plain.t.pairs.map((p) => {
    const q = refill.t.pairs.find((r) => r.x === p.x && r.y === p.y);
    return q && q.conflict.length && !p.conflict.length ? q : p;
  });
  const rows = all.filter((r) => !r.file.includes("variants") && r !== refill);

  const csv = (name: string, head: string[], lines: (string | number | boolean)[][]) =>
    writeFileSync(`results/${name}`, [head, ...lines].map((l) => l.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replaceAll('"', '""')}"` : c)).join(",")).join("\n") + "\n");
  mkdirSync("results", { recursive: true });

  const verdict = (hand: Label, found: Label) => (rank[hand] === rank[found] ? "agrees" : rank[hand] > rank[found] ? "stricter" : "TOO WEAK");
  const methods = rows.flatMap((r) => Object.keys(r.t.labels).map((m) => {
    const [hand, found] = [r.t.labels[m]!, r.t.derived[m]!];
    const mine = r.t.pairs.filter((p) => p.x === m || p.y === m);
    const kinds = [...new Set(mine.flatMap((p) => p.conflict))].sort();
    const late = [...new Set(mine.flatMap((p) => p.lateState).filter((w) => w.endsWith(`>${m}`)).map((w) => w.split(">")[0]!))];
    return { r, m, hand, found, verdict: verdict(hand, found), handles: r.t.byHandles[m]!, kinds, late, why: WHY[`${r.id}.${m}`] ?? "" };
  }));
  csv("methods.csv", ["object", "file", "method", "by hand", "derived", "verdict", "from the handles alone", "kinds of conflict", "state is out of real-time order if it misses", "why"],
    methods.map((x) => [x.r.id, x.r.file, x.m, x.hand, x.found, x.verdict, x.handles, x.kinds.join(" "), x.late.join(" "), x.why]));
  csv("conflicts.csv", ["object", "one", "other", "conflict", "only for the same", "one copy ahead by", "before", "apart", "state left"],
    rows.flatMap((r) => r.t.pairs.filter((p) => p.conflict.length).map((p) => {
      const w = p.witness[p.conflict[0]!]!;
      return [r.id, p.x, p.y, p.conflict.join(" "), p.sameKeys.join(" "), (p.needs ?? []).join(" "), w.before.join("; "), w.apart.join(" | "), w.state.length > 260 ? `${w.state.slice(0, 260)} …` : w.state];
    })));
  csv("judgement.csv", ["object", "one", "other", "finding", "calls"],
    rows.flatMap((r) => r.t.pairs.flatMap((p) => [
      ...(p.answer ? [[r.id, p.x, p.y, "answer that no order gives", p.witness.answer!.apart.join(" | ")]] : []),
      ...(p.lateState.length ? [[r.id, p.x, p.y, `state is out of real-time order: ${p.lateState.join(" ")}`, ""]] : []),
    ])));

  const n = (f: (x: (typeof methods)[number]) => boolean) => methods.filter(f).length;
  const names = (f: (x: (typeof methods)[number]) => boolean) => methods.filter(f).map((x) => `${x.r.id}.${x.m}`);
  const conflicts = rows.flatMap((r) => r.t.pairs.filter((p) => p.conflict.length).map((p) => ({ r, p })));
  const summary = {
    kind: "Counted by enumeration on the runtime's own fields and joins. No clock.",
    objects: rows.length, methods: methods.length, byLabel: Object.fromEntries((Object.keys(rank) as Label[]).map((l) => [l, n((x) => x.hand === l)])),
    states: all.reduce((k, r) => k + r.t.states, 0), pairsOfCalls: all.reduce((k, r) => k + r.t.trios, 0), longerHistories: all.reduce((k, r) => k + r.t.histories, 0),
    notExhaustive: rows.filter((r) => r.t.cut).map((r) => r.id),
    agrees: n((x) => x.verdict === "agrees"),
    stricter: names((x) => x.verdict === "stricter"),
    tooWeak: names((x) => x.verdict === "TOO WEAK"),
    withRule: rows.filter((r) => r.ruleBy !== "nobody").length,
    ruleFailsInOrder: rows.filter((r) => r.t.ruleFailsInOrder).map((r) => [r.id, r.t.ruleFailsInOrder]),
    conflictingPairs: conflicts.length,
    // The types already send a method that writes a register or a table to the leader.
    conflictsThatTheTypesAlreadyPrevent: conflicts.filter(({ r, p }) => [p.x, p.y].every((m) => rank[r.t.byHandles[m]!] >= 2)).length,
    pairsWithAnAnswerThatNoOrderGives: rows.flatMap((r) => r.t.pairs.filter((p) => p.answer)).length,
    pairsWithoutConflictThatCanBeOutOfRealTimeOrder: rows.flatMap((r) => r.t.pairs.filter((p) => p.lateState.length && !p.conflict.length)).length,
    foundOnlyByTheRule: conflicts.filter(({ p }) => p.conflict.every((k) => k === "rule")).map(({ r, p }) => `${r.id}: ${p.x}+${p.y}`),
    foundOnlyByLongerHistories: rows.flatMap((r) => r.t.onlyByBranches.map((m) => `${r.id}.${m}`)),
    handlesAlone: {
      sameAsDerived: n((x) => x.handles === x.found || (x.handles === "exclusive+sees" && x.found === "exclusive")),
      weaker: names((x) => rank[x.handles] < rank[x.found]),
      stricter: names((x) => Math.min(rank[x.handles], 2) > rank[x.found]),
      differsFromHand: names((x) => x.handles !== x.hand),
    },
    variants: Object.fromEntries(all.filter((r) => r.file.includes("variants")).map((r) => [r.id, r.t.derived])),
  };
  writeFileSync("results/summary.json", `${JSON.stringify(summary, null, 1)}\n`);
  console.log(JSON.stringify(summary, null, 1));
}
