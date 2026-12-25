/**
 * node run.mjs <experiment> [name of the result]     two shards side by side, then results/<name>.json and a table
 * Runs on the patched runtime that setup.mjs has put in the temporary directory.
 */
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { work } from "./setup.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const tsconfig = join(process.env.RUNTIME_DIR ?? work, "tsconfig.json");
if (!existsSync(tsconfig)) throw new Error("run `npm run setup` first");
const [name = "envelope", as = name] = process.argv.slice(2);
const shards = 2;
const rows = (await Promise.all(Array.from({ length: shards }, (_, i) => new Promise((done, fail) => {
  const p = spawn(join(here, "node_modules/.bin/tsx"), ["--tsconfig", tsconfig, "src/bench.ts", name, `${i}/${shards}`], { cwd: here, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.on("close", (code) => (code ? fail(new Error(`shard ${i} failed`)) : done(out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)))));
})))).flat();
const key = (r) => JSON.stringify(r.point);
rows.sort((a, b) => key(a).localeCompare(key(b), "en", { numeric: true }) || a.system.localeCompare(b.system) || a.seed - b.seed);
const short = (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v);
writeFileSync(join(here, `results/${as}.json`), `${JSON.stringify({ kind: "simulated", experiment: name, rows: rows.map(({ secs, ...r }) => r) }, short)}\n`);
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
for (const g of Map.groupBy(rows, (r) => key(r) + r.system).values()) {
  const f = (pick) => mid(g.map(pick));
  const x = g[0].copies === undefined ? "" : `copies ${f((r) => r.copies).toFixed(1)} started ${f((r) => r.started)} moves ${f((r) => r.moves)}`;
  console.log(key(g[0]).padEnd(34), g[0].system.padEnd(7), `p50 ${f((r) => r.m.p50).toFixed(1)}`.padEnd(11), `p99 ${f((r) => r.m.p99).toFixed(0)}`.padEnd(10), `all ${f((r) => r.m.p99All).toFixed(0)}`.padEnd(9), `ok ${(100 * f((r) => r.m.ok)).toFixed(1)}%`.padEnd(10), `$ ${f((r) => r.m.cost).toFixed(2)}`.padEnd(8), `used ${(100 * f((r) => r.m.used)).toFixed(1)}%`, `over ${f((r) => r.m.overspend)}`, `waste ${(100 * f((r) => r.m.wasted)).toFixed(2)}%`, x, `(${f((r) => r.secs).toFixed(0)} s)`);
}
