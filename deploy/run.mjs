#!/usr/bin/env node
/**
 * node deploy/run.mjs <command>
 *
 *   plan                 what each stage does and costs. Touches nothing
 *   dry-run              typecheck and bundle all six Workers. Touches nothing
 *   local [stage]        rehearse every step on local workerd, or exactly the steps of one stage
 *        --one-process   without the second process: its calls stall for seconds on a busy machine
 *   smoke|standard|stress
 *                        ask for approval, deploy, measure, write results, tear everything down
 *        --keep          leave the Workers in place, disarmed (for the next stage)
 *   teardown             delete the Workers and all their data
 *   status               what this machine deployed and has not deleted
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { MAIN, GENS, ALL, deployArgs, healthy, makeCloud } from "./scripts/cloud.mjs";
import { costTable, stageCost } from "./scripts/cost.mjs";
import { runLab } from "./scripts/lab.mjs";
import { report } from "./scripts/report.mjs";
import { REGIONS, STAGES } from "./scripts/stages.mjs";

const root = dirname(fileURLToPath(import.meta.url));
const worker = join(root, "worker");
const stateDir = join(root, ".state");
const wranglerBin = join(worker, "node_modules/wrangler/bin/wrangler.js");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CI: "1" };
const [command, ...flags] = process.argv.slice(2);
const die = (m) => { console.error(m); process.exit(1); };

function wrangler(args, { quiet = false, allowFail = false } = {}) {
  const r = spawnSync(process.execPath, [wranglerBin, ...args], { cwd: worker, env, encoding: "utf8" });
  const text = `${r.stdout}${r.stderr}`;
  if (r.status !== 0 && !allowFail) throw new Error(`wrangler ${args[0]} failed:\n${text}`);
  if (!quiet) console.log(text.trim());
  return { ok: r.status === 0, text };
}
/** Which code a result belongs to. */
function code() {
  const git = (...a) => spawnSync("git", a, { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";
  return { commit: git("rev-parse", "--short", "HEAD") || "unknown", changed: git("status", "--porcelain", "--", "../runtime/src", "worker", "scripts", "run.mjs").split("\n").filter(Boolean).map((l) => l.trim()) };
}
const cloud = makeCloud({ wrangler, stateDir });
const { state, save, deployAll, teardown } = cloud;

/** Only a person at a terminal can approve a deployment. There is no flag, so that no script or agent can. */
async function approval(stageName) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) die("Nothing has been done. A person has to run this in a terminal and approve it there.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Type "${stageName}" to deploy: `);
  rl.close();
  if (answer.trim() !== stageName) die("Nothing has been done.");
}

async function deployed(stageName) {
  const stage = STAGES[stageName];
  const cost = stageCost(stage);
  console.log(`Stage ${stageName}: at most ${stage.maxOps.toLocaleString("en-US")} calls in ${stage.armMinutes} minutes, at most $${cost.total.toFixed(2)} at list price (estimate; the paid plan's allowance may cover it).`);
  console.log(`This creates 6 Workers on your Cloudflare account (${ALL.join(", ")})${flags.includes("--keep") ? "" : " and deletes them afterwards"}.`);
  const c = code();
  if (c.changed.length) die(`The code has uncommitted changes, so nobody could say later what was measured:\n${c.changed.join("\n")}\nCommit them, or run from a clean clone.`);
  const me = wrangler(["whoami"], { quiet: true, allowFail: true }).text;
  if (/not authenticated/i.test(me)) die("Not logged in: npx wrangler login");
  if (!process.env.CLOUDFLARE_ACCOUNT_ID && (me.match(/\b[0-9a-f]{32}\b/g) ?? []).length > 1) die("Several accounts: set CLOUDFLARE_ACCOUNT_ID to the one to use.");

  await approval(stageName);
  const old = state();
  if (old?.build === "v2") die("The Workers of an earlier run are on build v2, and v1 cannot read their state. Run teardown first.");
  let s, result, failed = null;
  const interrupted = () => {
    console.error("\nInterrupted: cleaning up.");
    if (!flags.includes("--keep")) teardown();
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    s = await deployAll();
    result = await runLab(stageName, stage, {
      label: `measured on deployed Cloudflare Workers and Durable Objects, ${new Date().toISOString().slice(0, 10)}`,
      local: false, main: s.urls[MAIN], gens: Object.fromEntries(REGIONS.map((r) => [r, s.urls[GENS[r]]])), token: s.token,
      async redeploy(build) {
        s.build = build;
        save(s);
        // Not blocking: the driver goes on watching while wrangler works.
        for (const name of [MAIN, ...Object.values(GENS)]) {
          await new Promise((ok, no) => {
            const p = spawn(process.execPath, [wranglerBin, ...deployArgs(name, build)], { cwd: worker, env, stdio: "ignore" });
            p.on("exit", (c) => (c === 0 ? ok() : no(new Error(`redeploy of ${name} failed`))));
          });
        }
      },
    });
    write(stageName, result);
  } catch (e) {
    failed = e;
    console.error(String(e.message ?? e));
  } finally {
    if (flags.includes("--keep") && s) console.log("Kept, disarmed. Run `node deploy/run.mjs teardown` when you are done.");
    else teardown();
  }
  process.exit(!failed && result?.ok ? 0 : 1);
}

function write(name, result) {
  result.code = code();
  const dir = join(root, "results");
  mkdirSync(dir, { recursive: true });
  const base = result.local ? `local-rehearsal${name === "local" ? "" : `-of-${name}`}${flags.includes("--one-process") ? "-one-process" : ""}` : `${name}-${result.startedAt.slice(0, 16).replace(/[:T]/g, "-")}`;
  writeFileSync(join(dir, `${base}.json`), JSON.stringify(result, null, 1) + "\n");
  writeFileSync(join(dir, `${base}.md`), report(result));
  console.log(`\n${result.ok ? "PASSED" : `NOT PASSED${result.stopped ? `: ${result.stopped}` : ""}`}. ${result.checks.filter((c) => c.ok).length} of ${result.checks.length} checks. Results: deploy/results/${base}.md and .json`);
}

// ---- local ---------------------------------------------------------------------

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/**
 * The same bundles and configs under `wrangler dev`. The lab runs in one
 * process and the us-east generator in a second one, which reaches the
 * objects through its cross-script binding, as a deployed one does. The other
 * regions use the lab's own generator, to save memory.
 */
async function local() {
  const stage = flags.find((f) => !f.startsWith("--")) ?? "local";
  const oneProcess = flags.includes("--one-process");
  if (!STAGES[stage]) die(`no stage ${stage}`);
  const dir = mkdtempSync(join(tmpdir(), "eo-lab-"));
  const token = randomBytes(32).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const secrets = join(dir, "secrets.env");
  writeFileSync(secrets, `ADMIN_TOKEN=${token}\nINTERNAL_SECRET=${secret}\n`, { mode: 0o600 });
  const e = { ...env, WRANGLER_LOG_PATH: join(dir, "logs"), WRANGLER_REGISTRY_PATH: join(dir, "registry") };
  let children = [];
  const start = async (build) => {
    const common = (port, inspector) => ["dev", "--port", String(port), "--inspector-port", String(inspector), "--ip", "127.0.0.1", "--var", `BUILD:${build}`, "--var", "LOCAL:1", "--env-file", secrets, "--show-interactive-dev-session=false", "--log-level", "error"];
    const run = (args) => {
      const p = spawn(process.execPath, [wranglerBin, ...args], { cwd: worker, env: e, stdio: ["ignore", "ignore", "inherit"] });
      children.push(p);
    };
    const [a, b, i, j] = [await freePort(), await freePort(), await freePort(), await freePort()];
    run([...common(a, i), "-c", "wrangler.jsonc", "--persist-to", join(dir, "state")]);
    const main = `http://127.0.0.1:${a}`;
    await healthy(main, build, 120);
    if (oneProcess) return { main, gens: Object.fromEntries(REGIONS.map((r) => [r, main])) };
    run([...common(b, j), "-c", "gen.jsonc", "--env", "us-east", "--persist-to", join(dir, "gen-state")]);
    const gen = `http://127.0.0.1:${b}`;
    await healthy(gen, build, 120);
    return { main, gens: Object.fromEntries(REGIONS.map((r) => [r, r === "us-east" ? gen : main])) };
  };
  const stop = async () => {
    const now = children;
    children = [];
    await Promise.all(now.map((p) => new Promise((ok) => {
      if (p.exitCode !== null) return ok();
      p.once("exit", ok);
      p.kill("SIGTERM");
      setTimeout(() => p.kill("SIGKILL"), 8000).unref();
    })));
  };
  const bye = async () => { await stop(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); };
  process.once("SIGINT", () => bye().then(() => process.exit(130)));
  process.once("SIGTERM", () => bye().then(() => process.exit(143)));
  try {
    const target = { label: "LOCAL REHEARSAL on workerd on one busy laptop. No number here is a measurement of Cloudflare", local: true, token, ...(await start("v1")) };
    target.redeploy = async (build) => { await stop(); Object.assign(target, await start(build)); };
    const result = await runLab(stage, STAGES[stage], target);
    write(stage, result);
    process.exitCode = result.ok ? 0 : 1;
  } finally {
    await bye();
  }
}

function dryRun() {
  const t = spawnSync("npm", ["run", "typecheck"], { cwd: worker, encoding: "utf8" });
  if (t.status !== 0) die(t.stdout + t.stderr);
  console.log("typecheck: ok");
  for (const name of [MAIN, ...Object.values(GENS)]) {
    const region = Object.keys(GENS).find((r) => GENS[r] === name);
    const { text } = wrangler(["deploy", "--dry-run", ...(region ? ["-c", "gen.jsonc", "--env", region] : ["-c", "wrangler.jsonc"])], { quiet: true });
    if (name === MAIN || /WARN|ERROR/i.test(text)) console.log(text.trim());
    console.log(`${name}: ${/Total Upload.*/.exec(text)?.[0] ?? "?"}`);
  }
  console.log("Nothing was deployed.");
}

if (!existsSync(wranglerBin) && command !== "plan") die("First: (cd deploy/worker && npm ci)");
switch (command) {
  case "plan": {
    const { local: _, ...stages } = STAGES;
    console.log(costTable(stages));
    break;
  }
  case "dry-run": dryRun(); break;
  case "local": await local(); break;
  case "smoke": case "standard": case "stress": await deployed(command); break;
  case "teardown": teardown(); break;
  case "status": { const s = state(); console.log(s ? `Deployed from here and not deleted: ${s.made.join(", ")} (build ${s.build})` : "Nothing is deployed from here."); break; }
  default: console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].split("\n").slice(2).map((l) => l.replace(/^ \* ?/, "")).join("\n"));
}
