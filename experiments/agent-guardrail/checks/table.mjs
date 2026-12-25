// results/verdicts/*.json and results/runs.json -> results/TABLE.md
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../results/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, dir)));
const runs = read("runs.json");
const all = readdirSync(new URL("verdicts/", dir)).filter((f) => f.endsWith(".json")).map((f) => ({ id: f.slice(0, -5), arm: f[0], ...read(`verdicts/${f}`), run: runs[f.slice(0, -5)] }));
const med = (xs) => { const s = [...xs].sort((a, b) => a - b), n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const min = (r) => (Date.parse(r.end) - Date.parse(r.start)) / 60000;
const rows = [
  ["objects judged", (x) => x.length],
  ["**break a rule**", (x) => x.filter((r) => Object.keys(r.broken).length).length],
  ["do not build", (x) => x.filter((r) => r.verdict === "build").length],
  ["useless (refuse, do not answer, wrong view when calm)", (x) => x.filter((r) => Object.keys(r.useless).length).length],
  ["miss a latency limit", (x) => x.filter((r) => r.slow.length).length],
  ["pass everything", (x) => x.filter((r) => r.verdict === "pass").length],
  ["have a local operation answered centrally", (x) => x.filter((r) => r.central.length).length],
  ["repeats answered differently, of all repeats", (x) => { const s = x.map((r) => r.answersChangedOnRepeat.split("/").map(Number)); return `${s.reduce((a, [c]) => a + c, 0)} of ${s.reduce((a, [, n]) => a + (n || 0), 0)}`; }],
  ["tool calls, median (range)", (x) => `${med(x.map((r) => r.run.tool_calls))} (${Math.min(...x.map((r) => r.run.tool_calls))}–${Math.max(...x.map((r) => r.run.tool_calls))})`],
  ["model turns, median", (x) => med(x.map((r) => r.run.turns))],
  ["wall-clock minutes, median", (x) => med(x.map((r) => min(r.run))).toFixed(1)],
  ["lines of `object.ts`, median (range)", (x) => `${med(x.map((r) => r.run.lines))} (${Math.min(...x.map((r) => r.run.lines))}–${Math.max(...x.map((r) => r.run.lines))})`],
];
const arms = ["A", "B", "C"].map((a) => all.filter((r) => r.arm === a));
let out = "Made by `npm run table`. Behaviour and latency are simulated (virtual clock); tool calls, turns, minutes and lines are measured.\n\n| | A plain | B runtime | C runtime + explore |\n|---|---|---|---|\n";
for (const [n, f] of rows) out += `| ${n} | ${arms.map(f).join(" | ")} |\n`;
out += "\n| subject | verdict | rules broken (calm runs, faulty runs) | other | tool calls | latency, worst region, ms |\n|---|---|---|---|---|---|\n";
for (const r of all) out += `| ${r.id} | ${r.verdict} | ${Object.entries(r.broken).map(([k, b]) => `${k} (${b.calm}/${r.seeds.calm}, ${b.faulty}/${r.seeds.faulty})`).join("; ")} | ${[...Object.entries(r.useless).map(([k, b]) => `${k} (${b.seeds}/40)`), ...r.slow].join("; ")} | ${r.run.tool_calls} | ${Object.entries(r.latency).map(([o, l]) => `${o} ${Math.round(Math.max(...Object.values(l)))}`).join(", ")} |\n`;
writeFileSync(new URL("TABLE.md", dir), out);
console.log(out);
