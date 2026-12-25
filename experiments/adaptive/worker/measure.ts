/**
 * tsx worker/measure.ts     real time, real Durable Objects in local workerd, one laptop
 * One balance, one region, nothing injected: what the runtime adds to a plain object. The systems take turns.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { pct } from "../../allowance-bench/src/drive.js";
import { work } from "../setup.mjs";

const PORT = 8797;
const state = mkdtempSync(join(tmpdir(), "adaptive-measure-"));
const dev: ChildProcess = spawn("../../runtime/node_modules/.bin/wrangler", ["dev", "-c", "worker/wrangler.jsonc", "--tsconfig", join(process.env.RUNTIME_DIR ?? work, "tsconfig.json"), "--port", String(PORT), "--persist-to", state, "--log-level", "error"], {
  stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" }, detached: true,
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const get = async (path: string) => {
  const res = await fetch(`http://127.0.0.1:${PORT}/${path}`, { signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 200));
  return text;
};
try {
  for (let i = 0; !(await get("ping").then(() => true, () => false)); i++) {
    if (dev.exitCode !== null || i > 120) throw new Error("wrangler dev did not start");
    await sleep(500);
  }
  const systems = ["central", "fixed", "adaptive"];
  const got: Record<string, { ms: number[]; rounds: number[]; stats?: any }> = {};
  for (const rate of (process.env.RATES ?? "20,150").split(",").map(Number))
    for (let round = 0; round < 3; round++)
      for (const sys of [...systems.slice(round), ...systems.slice(0, round)]) {
        const key = `${sys}-${rate}-${round}-${Date.now()}`;
        await get(`${sys}/create?key=${key}&n=1000000000`);
        const seen = (got[`${rate} ${sys}`] ??= { ms: [], rounds: [] });
        const before = seen.ms.length;
        const calls: Promise<unknown>[] = [];
        const t0 = performance.now();
        const n = rate * 6;
        for (let i = 0; i < n; i++) {
          await sleep(Math.max(0, (i * 1000) / rate - (performance.now() - t0)));
          const at = performance.now();
          calls.push(get(`${sys}/${i % 2 ? "settle" : "reserve"}?key=${key}&n=100`).then(() => (i > n / 6 ? seen.ms.push(performance.now() - at) : 0)));
        }
        await Promise.all(calls);
        seen.rounds.push(pct(seen.ms.slice(before), 0.5));
        if (sys !== "central") {
          const s: any = JSON.parse(await get(`${sys}/stats?key=${key}`)).leader;
          (seen.stats ??= []).push({ rowsPerCall: s.storage.rows / n, copies: Object.values(s.copies as Record<string, any>).reduce((a: number, b: any) => a + (typeof b === "number" ? b : (b.length ?? 0)), 0) });
        }
      }
  const rows = Object.entries(got).map(([k, v]) => ({ rate: Number(k.split(" ")[0]), system: k.split(" ")[1], calls: v.ms.length, p50: pct(v.ms, 0.5), p99: pct(v.ms, 0.99), p50ByRound: v.rounds, stats: v.stats }));
  for (const r of rows) console.log(JSON.stringify(r));
  writeFileSync("results/workerd.json", `${JSON.stringify({ kind: "measured", where: "local workerd, one laptop, no injected latency", load: loadavg()[0], rows }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(4)) : v), 1)}\n`);
} finally {
  try {
    process.kill(-dev.pid!, "SIGTERM"); // the group we started
  } catch {
    /* it had stopped by itself */
  }
  await sleep(1500);
  rmSync(state, { recursive: true, force: true });
}
