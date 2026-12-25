/** Runs a tool and keeps its output, and object.ts as it was, in history/. */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
const [name, tool, ...args] = process.argv.slice(2);
const r = spawnSync("npx", [tool, ...args], { encoding: "utf8", timeout: 100_000, maxBuffer: 1 << 26 });
const out = (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? `\n${r.error.message}\n` : "");
const n = String(readdirSync("history").filter((f) => f.endsWith(".txt")).length + 1).padStart(3, "0");
writeFileSync(`history/${n}-${name}.txt`, `exit ${r.status}\n${out.slice(0, 40_000)}`);
if (existsSync("object.ts")) copyFileSync("object.ts", `history/${n}-object.ts.keep`);
process.stdout.write(out.length > 20_000 ? out.slice(0, 20_000) + "\n... cut\n" : out);
process.exit(r.status ?? 1);
