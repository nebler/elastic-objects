/**
 * npm run bench -- <set> [variant,variant...] [--fresh]
 *
 * Runs every variant on every case of a set (cases.ts) with every seed, in two
 * processes, and appends to results/<set>.jsonl. What is there already is not
 * run again, except with --fresh. Then prints the table.
 */
import { fork } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { SETS } from "./cases.js";
import { VARIANTS } from "./variants.js";
import type { Job } from "./worker.js";

const [set = "tune", list, ...flags] = process.argv.slice(2);
const cases = SETS[set]!;
const variants = !list || list.startsWith("--") ? Object.keys(VARIANTS) : list.split(",");
const file = `results/${set}.jsonl`;
const read = (): any[] => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
if ([list, ...flags].includes("--fresh")) {
  const keep = read().filter((r) => !variants.includes(r.variant));
  writeFileSync(file, keep.map((r) => `${JSON.stringify(r)}\n`).join(""));
}
const id = (j: Job) => `${j.variant}|${j.case}|${j.seed}`;
const done = new Set(read().map(id));
const jobs: Job[] = variants.flatMap((variant) => Object.entries(cases).flatMap(([name, c]) => c.seeds.map((seed) => ({ set, variant, case: name, seed })))).filter((j) => !done.has(id(j)));
await Promise.all(
  [0, 1].map(async () => {
    if (!jobs.length) return;
    let child: ReturnType<typeof fork> | undefined;
    let runs = "";
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const runtime = VARIANTS[job.variant]!.rec ? "tsconfig.rec.json" : "tsconfig.json";
      if (runtime !== runs) {
        child?.removeAllListeners("exit");
        child?.kill();
        child = fork(new URL("./worker.ts", import.meta.url), { execArgv: process.execArgv, stdio: "inherit", env: { ...process.env, TSX_TSCONFIG_PATH: runtime } });
        runs = runtime;
      }
      const c = child!;
      const r: any = await new Promise((resolve, reject) => {
        c.once("message", resolve);
        c.once("exit", (code) => reject(new Error(`worker ended: ${code}`)));
        c.send(job!);
      });
      c.removeAllListeners("exit");
      if (r.failed) console.error(`FAILED ${id(job)}: ${r.failed}`);
      else appendFileSync(file, `${JSON.stringify(r, (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v))}\n`);
    }
    child?.kill();
  }),
);

const rows = read();
const mid = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
/** Over the requests of all seeds together. */
const pooled = (rs: any[], p: number) => {
  const all = rs.flatMap((r) => r.top).sort((a: number, b: number) => b - a);
  return all[Math.floor((1 - p) * rs.reduce((s, r) => s + r.warm, 0))] ?? 0;
};
for (const name of Object.keys(cases)) {
  console.log(`\n${name}`.padEnd(17), "  p50    p99  worst  p99.9 | last 1%: p50  p99 | used   refused wrongly  errors  over  least  books | no: p50  p99 |  msgs  rows  $/M");
  for (const v of variants) {
    const rs = rows.filter((r) => r.case === name && r.variant === v);
    if (!rs.length) continue;
    const f = (k: string) => mid(rs.map((r) => r[k]));
    const n = (x: number, d: number, w: number) => x.toFixed(d).padStart(w);
    console.log(v.padEnd(16), n(f("p50"), 1, 5), n(pooled(rs, 0.99), 0, 6), n(Math.max(...rs.map((r) => r.p99)), 0, 6), n(pooled(rs, 0.999), 0, 6), " |", n(mid(rs.map((r) => r.last1.p50)), 0, 11), n(mid(rs.map((r) => r.last1.p99)), 0, 5), "|", n(100 * f("used"), 1, 5), n(100 * f("falseRefusals"), 2, 12), n(100 * f("errors"), 2, 10), n(100 * Math.max(...rs.map((r) => r.overspend)), 2, 7), n(Math.min(...rs.map((r) => r.least ?? NaN)), 0, 6), (rs[0].books ? (rs.every((r) => !r.books.length) ? "ok" : "BAD") : "-").padStart(5), "|", n(mid(rs.map((r) => r.kinds.no.p50)), 0, 7), n(mid(rs.map((r) => r.kinds.no.p99)), 0, 4), " |", n(f("messages"), 2, 5), n(f("rows"), 2, 5), n(f("dollars"), 2, 5));
  }
}
