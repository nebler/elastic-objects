// Runs the demo Worker on workerd directly (through Miniflare), without
// `wrangler dev` around it.
//
//   node scripts/serve.mjs [--var KEY:VALUE ...]      PORT=8787 by default
//
// Why: `wrangler dev` puts a proxy Worker, per-request logging and a span
// exporter in front of the Worker. Those cap the local host at a few hundred
// requests per second, which hides the comparison. The code and the runtime
// are the same: the bundle comes from `wrangler deploy --dry-run` and the
// settings come from wrangler.jsonc. Nothing is deployed.
//
// It also does not hot-reload, so editing runtime/ cannot reset a running sale.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig } from "wrangler";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "elastic-demo-"));
const out = join(work, "bundle");
const clean = () => rmSync(work, { recursive: true, force: true, maxRetries: 3 });
process.on("exit", clean); // Miniflare's own signal hook may exit before stop() finishes
const env = { ...process.env, WRANGLER_LOG_PATH: join(work, "logs"), WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };

// RUNTIME_DIR runs the demo against another copy of the runtime (0.3 or later).
const rt = process.env.RUNTIME_DIR;
const entries = { "": "src/index.ts", "/cloudflare": "src/cloudflare.ts", "/core": "src/core/index.ts", "/examples/ticket-sale": "examples/ticket-sale.ts" };
const alias = rt ? Object.entries(entries).flatMap(([name, file]) => ["--alias", `@elastic-objects/runtime${name}:${rt}/${file}`]) : [];
const build = spawnSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", "--dry-run", "--outdir", out, ...alias], { cwd: root, env, encoding: "utf8" });
if (build.status !== 0) {
  console.error(build.stdout + build.stderr);
  process.exit(1);
}

const config = unstable_readConfig({ config: join(root, "wrangler.jsonc") }, { hideWarnings: true });
const vars = { ...config.vars };
process.argv.forEach((a, i, all) => {
  if (a !== "--var") return;
  const [k, ...v] = all[i + 1].split(":");
  vars[k] = v.join(":");
});

// The entry point must come first in Miniflare's module list.
const files = readdirSync(out).filter((f) => /\.(js|wasm)$/.test(f)).sort((a, b) => Number(b === "index.js") - Number(a === "index.js"));
const mf = new Miniflare(convertV4MiniflareOptions({
  logRequests: false,
  port: Number(process.env.PORT ?? 8787),
  modules: files.map((f) => ({ type: f.endsWith(".wasm") ? "CompiledWasm" : "ESModule", path: join(out, f), contents: readFileSync(join(out, f)) })),
  modulesRoot: out,
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
  bindings: vars,
  durableObjects: Object.fromEntries(config.durable_objects.bindings.map((b) => [b.name, { className: b.class_name, useSQLite: true }])),
  resourcePersistencePath: join(work, "state"), // a fresh sale every start; removed on exit
}));

let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await mf.dispose().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);

console.log(`demo Worker on ${await mf.ready}`);
