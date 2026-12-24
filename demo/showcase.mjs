// One command for the whole showcase: `npm run showcase` (or `bun run showcase`).
//
// Installs what is missing, builds the dashboard, starts the real Worker (:8787)
// and the load generator, which also serves the dashboard (:8788), prints the
// URL, and stops both on Ctrl-C.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const WORKER_PORT = 8787;
const APP_PORT = 8788;
const VARS = {
  // One object answers 1000 / 20 = 50 requests/s: the ~1,000/s soft limit of
  // a Durable Object scaled down 20x, for both sides. The crowd then offers 5x
  // that with room to spare, even on a busy laptop.
  CPU_MS_PER_OP: "20",
  // Host protection only. High enough that it should never trigger; if it
  // does, the dashboard says so.
  MAX_INFLIGHT: "1500",
};

const die = (msg) => {
  console.error(`\n${msg}`);
  stop(1);
};
const children = [];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  const t0 = Date.now();
  const wait = setInterval(() => {
    const alive = children.filter((c) => c.exitCode === null && c.signalCode === null);
    if (alive.length === 0 || Date.now() - t0 > 5000) {
      for (const c of alive) c.kill("SIGKILL");
      clearInterval(wait);
      if (code === 0) console.log("stopped");
      process.exit(code);
    }
  }, 50);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop(0));

function run(label, cmd, args, cwd) {
  console.log(`· ${label}`);
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.error || r.status !== 0) {
    console.error((r.stdout ?? "") + (r.stderr ?? "") + (r.error ?? ""));
    process.exit(1);
  }
}

function start(name, cmd, args, opts) {
  // Own process group, so Ctrl-C reaches this script only and it can stop them in order.
  const c = spawn(cmd, args, { ...opts, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  for (const s of [c.stdout, c.stderr]) s.on("data", (d) => (tail = (tail + d).slice(-4000)));
  c.on("error", (e) => die(`${name}: ${e.message}`));
  c.on("exit", (code) => !stopping && die(`${name} exited (${code})\n${tail}`));
  children.push(c);
}

const free = (port) =>
  new Promise((res) => {
    const s = createServer().once("error", () => res(false)).once("listening", () => s.close(() => res(true)));
    s.listen(port);
  });
async function up(url, name, ms = 30_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (r?.ok) return r;
    await new Promise((r) => setTimeout(r, 200));
  }
  die(`${name} did not come up on ${url}`);
  await new Promise(() => {});
}

for (const p of [WORKER_PORT, APP_PORT]) {
  if (await free(p)) continue;
  console.error(`Port ${p} is in use. Stop whatever is listening there (lsof -i :${p}) and try again.`);
  process.exit(1);
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
for (const dir of ["worker", "dashboard"]) {
  if (!existsSync(join(here, dir, "node_modules"))) run(`installing demo/${dir}`, npm, ["install", "--no-fund", "--no-audit"], join(here, dir));
}
let bun = "bun";
if (spawnSync("bun", ["--version"]).status !== 0) {
  bun = join(here, "node_modules/.bin/bun"); // the load generator needs Bun
  if (!existsSync(bun)) run("installing bun locally", npm, ["install", "--no-save", "--no-fund", "--no-audit", "bun@1"], here);
}
run("building the dashboard", npm, ["run", "build"], join(here, "dashboard"));

console.log("· starting the Worker and the load generator");
start("worker", process.execPath, ["scripts/serve.mjs", ...Object.entries(VARS).flatMap(([k, v]) => ["--var", `${k}:${v}`])], {
  cwd: join(here, "worker"),
  env: { ...process.env, PORT: String(WORKER_PORT) },
});
await up(`http://127.0.0.1:${WORKER_PORT}/api/config`, "worker");
start("load generator", bun, ["run", "control-server.ts"], {
  cwd: join(here, "load"),
  env: { ...process.env, PORT: String(APP_PORT), BACKEND: `http://127.0.0.1:${WORKER_PORT}`, SCALE: "0.0625", MAX_INFLIGHT: "256", STATIC: join(here, "dashboard/dist") },
});
await up(`http://127.0.0.1:${APP_PORT}/control/status`, "load generator");

// Prove both sides work before inviting anyone to look.
const reset = await fetch(`http://127.0.0.1:${APP_PORT}/control/reset`, { method: "POST", body: '{"tickets":3000}', signal: AbortSignal.timeout(15_000) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
if (!reset.ok) die(`The sale could not be opened: ${reset.error ?? JSON.stringify(reset)}`);
else console.log(`\n  Showcase ready:  http://localhost:${APP_PORT}\n  Click "Play the story" (about 90 s). Ctrl-C stops everything.\n`);
