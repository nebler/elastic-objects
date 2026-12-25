/** Prints results/*.jsonl and results/rows.json as Markdown tables: the median over the seeds (the mean of two). */
import { existsSync, readFileSync } from "node:fs";
import type { Row } from "./scenario.js";

type Line = Row & { case: string };
const at = (f: string) => new URL(`../results/${f}`, import.meta.url);
const mid = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
};
const show = (x: number) => (x === 0 ? "0" : Math.abs(x) >= 100 ? Math.round(x).toLocaleString("en-US") : Math.abs(x) >= 10 ? x.toFixed(0) : x.toFixed(1));
const cols: [string, (r: Line) => number, ((x: number) => string)?][] = [
  ["best granted p50", (r) => r.okP50], ["p99", (r) => r.okP99], ["'none' p50", (r) => r.noP50], ["p99", (r) => r.noP99],
  ["map p50", (r) => r.namedP50], ["map p99", (r) => r.namedP99],
  ["pay p50", (r) => r.payP50], ["pay p99", (r) => r.payP99],
  ["sold/s", (r) => r.soldPerSec], ["90% sold, s", (r) => r.sold90], ["99% sold, s", (r) => r.sold99], ["sold", (r) => r.sold],
  ["none", (r) => r.none], ["wrong none", (r) => r.wrongNone], ["wrong 'venue full'", (r) => r.wrongAny], ["overtaken", (r) => r.overtaken],
  ["refused, busy", (r) => r.overloaded + r.busy], ["unreachable", (r) => r.unreachable], ["failed in the cut, inside %", (r) => r.cutIn], ["elsewhere %", (r) => r.cutOut], ["blocks moved", (r) => r.moves],
  ["$ per 1,000 sold", (r) => r.usd, (x) => x.toFixed(4)],
];
for (const suite of ["rate", "flash", "regions", "taste", "wave", "kind", "groups", "none", "cut"]) {
  if (!existsSync(at(`${suite}.jsonl`))) continue;
  const lines = readFileSync(at(`${suite}.jsonl`), "utf8").trim().split("\n").filter(Boolean).map((x) => JSON.parse(x) as Line);
  if (!lines.length) continue;
  console.log(`\n### ${suite}\n\n| case | system | seeds | ${cols.map(([c]) => c).join(" | ")} |\n|---|---|${cols.map(() => "---").join("|")}|---|`);
  for (const key of new Set(lines.map((r) => `${r.case}|${r.system}`))) {
    const rows = lines.filter((r) => `${r.case}|${r.system}` === key);
    console.log(`| ${rows[0]!.case} | ${rows[0]!.system} | ${rows.length} | ${cols.map(([, f, s]) => (s ?? show)(mid(rows.map(f)))).join(" | ")} |`);
  }
  if (suite === "rate" || suite === "flash" || suite === "cut") {
    console.log(`\n| case | system | ${Object.keys(lines[0]!.servedBy).map((r) => `served in ${r}, %`).join(" | ")} | ${Object.keys(lines[0]!.rowBy).map((r) => `row, ${r}`).join(" | ")} |`);
    console.log(`|---|---|${Object.keys(lines[0]!.servedBy).map(() => "---|---|").join("")}`);
    for (const key of new Set(lines.map((r) => `${r.case}|${r.system}`))) {
      const rows = lines.filter((r) => `${r.case}|${r.system}` === key);
      const g = (f: (r: Line) => Record<string, number>) => Object.keys(f(rows[0]!)).map((r) => show(mid(rows.map((x) => f(x)[r]!)))).join(" | ");
      console.log(`| ${rows[0]!.case} | ${rows[0]!.system} | ${g((r) => r.servedBy)} | ${g((r) => r.rowBy)} |`);
    }
  }
}
if (existsSync(at("rows.json"))) {
  const rows = JSON.parse(readFileSync(at("rows.json"), "utf8")) as { pattern: string; policy: string; mean: number; p50: number; p99: number; messagesPerCall: number }[];
  const policies = [...new Set(rows.map((r) => r.policy))];
  console.log(`\n### rows of a table: mean ms (messages per call)\n\n| who calls a row | ${policies.join(" | ")} |\n|---|${policies.map(() => "---").join("|")}|`);
  for (const p of new Set(rows.map((r) => r.pattern))) console.log(`| ${p} | ${policies.map((q) => rows.find((r) => r.pattern === p && r.policy === q)!).map((r) => `${r.mean.toFixed(0)} (${r.messagesPerCall.toFixed(1)})`).join(" | ")} |`);
}
