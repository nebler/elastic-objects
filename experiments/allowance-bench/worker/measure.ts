/**
 * Real time, real Durable Objects, one laptop: tsx worker/measure.ts
 * Starts `wrangler dev`, replays the same trace against A, D-durable and E*
 * one after another, stops it, and simulates the same workload for comparison.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { drive, pct } from "../src/drive.js";
import { SYSTEMS } from "../src/systems.js";
import { REGIONS } from "../src/world.js";
import { build } from "../src/workload.js";

const PORT = 8793;
const base = `http://127.0.0.1:${PORT}`;
const [SECONDS, WARM] = [Number(process.env.SECONDS ?? 45), 15_000];
const w = build({ seed: 1, seconds: SECONDS, rate: 30, fill: 1.3 });
const b = w.budgets[0]!;
const run = `r${Date.now()}`;
const get = async (path: string, q: Record<string, unknown>) => {
  const res = await fetch(`${base}/${path}?${new URLSearchParams(Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])))}`, { signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(text.slice(0, 200));
  return text;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const state = mkdtempSync(join(tmpdir(), "allowance-bench-"));
const dev: ChildProcess = spawn("../../runtime/node_modules/.bin/wrangler", ["dev", "-c", "worker/wrangler.jsonc", "--port", String(PORT), "--persist-to", state, "--log-level", "error"], {
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  detached: true,
});
try {
  for (let i = 0; ; i++) {
    if (dev.exitCode !== null) throw new Error("wrangler dev stopped");
    if (await get("ping/x", {}).then(() => true, () => false)) break;
    if (i > 120) throw new Error("wrangler dev did not start");
    await sleep(500);
  }
  const rows = [];
  for (const sys of ["A", "D", "E"]) {
    const key = `${sys}-${run}`;
    await get(`${sys}/create`, { key, region: "us-east", units: b.units });
    const ping: number[] = [];
    const seen: { region: string; ms: number; t: number; ok: boolean }[] = [];
    let failed = 0;
    let spent = 0;
    const t0 = performance.now();
    await Promise.all(
      w.requests.map(async (r) => {
        await sleep(r.t - (performance.now() - t0));
        const at = performance.now();
        const q = { key, region: r.region, est: r.est, actual: r.actual, perSec: b.unitsPerSec * b.shares[r.region]! };
        try {
          const ok = (await get(`${sys}/reserve`, q)) === "true";
          seen.push({ region: r.region, ms: performance.now() - at, t: r.t, ok });
          if (!ok) return;
          if (r.id % 5 === 0) {
            const p = performance.now();
            await get("ping/x", {});
            ping.push(performance.now() - p);
          }
          await sleep(r.dur);
          spent += r.actual;
          await get(`${sys}/settle`, q);
        } catch {
          failed++;
        }
      }),
    );
    const ok = seen.filter((x) => x.ok && x.t > WARM);
    const row = {
      system: { A: "A", D: "D-durable", E: "E*" }[sys]!,
      requests: w.requests.length, refused: seen.filter((x) => !x.ok).length, failed, overspend: Math.max(0, spent - b.units),
      p50: pct(ok.map((x) => x.ms), 0.5), p99: pct(ok.map((x) => x.ms), 0.99), pingP50: pct(ping, 0.5), pingP99: pct(ping, 0.99),
      byRegion: Object.fromEntries(REGIONS.map((g) => [g, pct(ok.filter((x) => x.region === g).map((x) => x.ms), 0.5)])),
    };
    const { metrics: m } = await drive(await SYSTEMS[row.system]!(1), w, { warmMs: WARM });
    const all = { ...row, simulated: { p50: m.p50, p99: m.p99, byRegion: Object.fromEntries(REGIONS.map((g) => [g, m.byRegion[g]!.p50])) } };
    console.log(JSON.stringify(all));
    rows.push(all);
  }
  writeFileSync("results/workerd.json", `${JSON.stringify({ kind: "measured", where: "local workerd, one laptop, injected latency", load: loadavg()[0], seconds: SECONDS, rows }, (_, v) => (typeof v === "number" ? Number(v.toPrecision(5)) : v))}\n`);
} finally {
  try {
    process.kill(-dev.pid!, "SIGTERM"); // the group we started: wrangler and its workerd
  } catch {
    /* it had stopped by itself */
  }
  await sleep(1500);
  rmSync(state, { recursive: true, force: true });
}
