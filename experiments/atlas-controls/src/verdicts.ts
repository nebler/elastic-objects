/**
 * npm run table [-- moves|stays|even]: the elastic object against each control, by the atlas's own rule
 * (`compare` in ../atlas/src/table.ts, unchanged). As there, the elastic object gets the better of its two settings.
 * The columns `fast ...` give both sides 20,000 calls a second per object.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Cell, type Outcome, cell, compare } from "../../atlas/src/table.js";
import { WORKLOADS } from "../../atlas/src/workloads.js";
import { type ControlRow, ELASTIC } from "./systems.js";

const demand = process.argv[2] ?? "moves";
const dir = `results/${demand}`;
const rows = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).flatMap((f) => readFileSync(`${dir}/${f}`, "utf8").trim().split("\n").map((x) => JSON.parse(x) as ControlRow));
// The atlas's own runs of the elastic object. Where I repeated one, the numbers are the same; mine add the mean and p90.
const atlasDir = `../atlas/results/${demand === "moves" ? "" : demand}`;
for (const f of readdirSync(atlasDir).filter((f) => f.endsWith(".json")))
  for (const r of JSON.parse(readFileSync(`${atlasDir}/${f}`, "utf8")) as ControlRow[]) {
    if (r.system !== "tuned" && r.system !== "shipped") continue;
    const mine = rows.find((x) => x.workload === r.workload && x.rate === r.rate && x.system === r.system && x.seed === r.seed);
    if (!mine) rows.push(r);
    else if (Math.abs(mine.result!.main.p99 / r.result!.main.p99 - 1) > 1e-3) throw new Error(`${r.workload} ${r.rate}/s ${r.system} #${r.seed} is not what the atlas has`);
  }
const atlasFile = `../atlas/results/${demand === "moves" ? "" : `${demand}/`}TABLE.md`;
const atlas = existsSync(atlasFile) ? readFileSync(atlasFile, "utf8") : "";
const atlasSays = (w: string, rate: number) => new RegExp(`^\\| ${w} \\| ${rate}/s \\| \\*\\*(\\w+)\\*\\*`, "m").exec(atlas)?.[1] ?? "–";
const RANK = { lose: 0, tie: 1, win: 2 };
const COLUMNS = ["mover", "replicas", "both", "fast mover", "fast replicas", "fast both", "parts"];
const ms = (x: number | undefined) => (x === undefined ? "?" : x >= 20 ? x.toFixed(0) : x.toFixed(1));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]!;

const head = [`# Results: demand ${demand}`, "", "Written by `npm run table`. Simulated latency in ms, modelled dollars. Medians of the seeds. Verdicts are for the elastic object, by the atlas's rule.", "", `| workload | load | atlas | with "both" as one more rival | ${COLUMNS.join(" | ")} |`, `|---|---|---|---|${COLUMNS.map(() => "---|").join("")}`];
const why: string[] = ["", "## Why", ""];
const numbers: string[] = ["", "## Numbers", "", "Latency by method: p50 / p90 / p99, mean. For the elastic object p90 and mean are from seed 1 in most rows; ? where I did not repeat the run.", "", "| workload | load | system | rule and answers | latency | served | stale reads | $ per million | moves (seed 1) |", "|---|---|---|---|---|---|---|---|---|"];
for (const w of WORKLOADS)
  for (const rate of [10, 300, 3000]) {
    const of = (s: string) => rows.filter((r) => r.workload === w.name && r.rate === rate && r.system === s);
    const elastic = ["tuned", "shipped"].map((s) => cell(of(s))).filter((c): c is Cell => c !== null);
    const fast = ["fast elastic", "fast shipped"].map((s) => cell(of(s))).filter((c): c is Cell => c !== null);
    if (!elastic.length) continue;
    const cells: string[] = [];
    for (const s of COLUMNS) {
      const c = cell(of(s));
      if (!c) {
        cells.push("–");
        continue;
      }
      const mine = s.startsWith("fast") ? fast : elastic;
      if (!mine.length) {
        cells.push("–");
        continue;
      }
      const best = mine.map((e) => compare(e, c)).sort((a, b) => RANK[b.out] - RANK[a.out] || a.worse.length - b.worse.length)[0]!;
      cells.push(best.out);
      why.push(`- ${w.name} ${rate}/s against ${s}: **${best.out}**.${best.better.length ? ` Better: ${best.better.join(", ")}.` : ""}${best.worse.length ? ` Worse: ${best.worse.join(", ")}.` : ""}`);
    }
    // The rate limit has no reads, so copies change nothing and `mover` stands for `both`.
    const both = cells[COLUMNS.indexOf(w.read ? "both" : "mover")] as Outcome;
    const says = atlasSays(w.name, rate);
    const after = RANK[both] < RANK[says as Outcome] ? both : says;
    head.push(`| ${w.name} | ${rate}/s | ${says} | **${after}** | ${cells.join(" | ")} |`);
    for (const s of [...Object.keys(ELASTIC), ...COLUMNS]) {
      const rs = of(s);
      const c = cell(rs);
      if (!c) continue;
      const t = (m: string, k: "p90" | "mean") => median(rs.flatMap((r) => (r.tails?.[m] ? [r.tails[m][k]] : [])));
      const lat = Object.entries(c.methods).map(([m, v]) => `${m} ${ms(v.p50)} / ${ms(t(m, "p90"))} / ${ms(v.p99)}, ${ms(t(m, "mean"))}`).join("; ");
      numbers.push(`| ${w.name} | ${rate} | ${s in ELASTIC ? `elastic, ${s}` : s} | ${c.ok ? "ok" : `**${c.why}**`} | ${lat} | ${c.served === undefined ? "–" : `${(100 * c.served).toFixed(1)}%`} | ${c.stale === undefined ? "–" : `${(100 * c.stale).toFixed(1)}%`} | ${c.dollars.toFixed(2)} | ${rs.find((r) => r.seed === 1)?.moves?.join(", ") || "–"} |`);
    }
  }
writeFileSync(`${dir}/TABLE.md`, `${[...head, ...why, ...numbers].join("\n")}\n`);
console.log([...head, ...why].join("\n"));
