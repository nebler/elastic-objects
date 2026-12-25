/**
 * Mutation testing for `src/core`: break one mechanism at a time and see
 * whether the tests notice.
 *
 *   npm run mutants                     the quick subset, against the stress harness
 *   npm run mutants -- --all            every hand-written mutant
 *   npm run mutants -- --auto 60        a sample of generated mutants (see auto.mjs)
 *   npm run mutants -- --only a,b       these
 *   npm run mutants -- --suite tests    against every simulator test except the stress harness
 *   npm run mutants -- --check          only see that every mutant still applies
 *
 *   --seeds n    seeds of the stress harness per mutant: 60 for the quick subset, else 200 (about 90 s of CPU)
 *   --workers 2  mutants at a time
 *   --json f     write the results to f (and skip those that f already holds)
 *   --tests dir  take the tests from another directory, e.g. an older version
 *
 * A mutant is killed when a test fails. The working tree is never changed: each
 * worker has its own copy of the runtime in the temporary directory. Exit code
 * 1: a mutant survived that is not in `known.mjs`, or one does not apply.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildSync } from "esbuild";
import { automatic } from "./auto.mjs";
import { curated } from "./curated.mjs";
import { survivors } from "./known.mjs";

const ROOT = process.env.MUTANTS_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt } = parseArgs({
  options: {
    all: { type: "boolean" }, check: { type: "boolean" }, auto: { type: "string" }, only: { type: "string" },
    suite: { type: "string", default: "stress" }, seeds: { type: "string" }, workers: { type: "string", default: "2" },
    json: { type: "string" }, tests: { type: "string" }, limit: { type: "string", default: "300" },
  },
});

/** Read once: the source may be edited while mutants run. */
const texts = new Map();
const source = (file) => {
  if (!texts.has(file)) texts.set(file, readFileSync(join(ROOT, "src/core", file), "utf8"));
  return texts.get(file);
};

/** The changed files of a mutant, or why it does not apply. */
function apply(mutant) {
  const out = new Map();
  for (const [file, from, to] of mutant.edits) {
    const text = out.get(file) ?? source(file);
    const n = text.split(from).length - 1;
    if (n !== 1) return `${file}: the text occurs ${n} times`;
    out.set(file, text.replace(from, () => to));
  }
  return out;
}

opt.seeds ??= opt.all || opt.only || opt.auto ? "200" : "60";
const all = opt.auto ? automatic(source, Number(opt.auto)) : curated;
const wanted = opt.only?.split(",");
const chosen = all.filter((m) => (wanted ? wanted.includes(m.id) : opt.all || opt.auto || opt.check || m.quick));
const broken = chosen.map((m) => [m.id, apply(m)]).filter(([, r]) => typeof r === "string");
for (const [id, why] of broken) console.error(`${id} does not apply. ${why}`);
if (new Set(all.map((m) => m.id)).size !== all.length) throw new Error("two mutants share an id");
if (broken.length || !chosen.length) process.exit(1);
console.log(`${chosen.length} mutants`);
if (opt.check) process.exit(0);

function workspace() {
  const base = mkdtempSync(join(tmpdir(), "mutants-"));
  const dir = join(base, "runtime");
  const skip = /node_modules|\.wrangler/;
  for (const d of ["src", "examples", "README.md", "CONTRACT.md", "package.json", "tsconfig.json"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true, filter: (p) => !skip.test(p.slice(ROOT.length)) });
  cpSync(opt.tests ?? join(ROOT, "test"), join(dir, "test"), { recursive: true });
  if (existsSync(join(ROOT, "../examples"))) cpSync(join(ROOT, "../examples"), join(base, "examples"), { recursive: true, filter: (p) => !p.includes("node_modules") });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "vitest.config.ts"), `export default { cacheDir: ${JSON.stringify(join(base, "cache"))}, test: { include: ["test/**/*.sim.test.ts", "test/sim.test.ts"], testTimeout: 6e7 } };`);
  return { base, dir };
}

/** The stress harness runs without a test runner, which saves seconds per mutant. Older versions of the tests have no `cli.ts`. */
const bundled = opt.suite === "stress" && existsSync(join(opt.tests ?? join(ROOT, "test"), "stress/cli.ts"));

/** Run the tests in `dir`. Processes get a limit on CPU time, not on real time: a busy machine must not kill mutants. */
function test(dir) {
  const files = opt.suite === "stress" ? ["test/stress"] : ["--exclude", "test/stress*", "--exclude", "test/stress/**"];
  if (bundled) buildSync({ entryPoints: [join(dir, "test/stress/cli.ts")], outfile: join(dir, "stress.mjs"), bundle: true, platform: "node", format: "esm", logLevel: "error" });
  const args = bundled ? ["--max-old-space-size=1500", join(dir, "stress.mjs")] : [join(ROOT, "node_modules/vitest/vitest.mjs"), "run", "--bail", "1", "--maxWorkers", "1", "--reporter", "json", ...files];
  const env = { ...process.env, CI: "1", KEEP_GOING: "", ...(opt.suite === "stress" && { SEEDS: opt.seeds }) };
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn("/bin/sh", ["-c", `ulimit -t ${Number(opt.limit)}; exec "$0" "$@"`, process.execPath, ...args], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const stop = () => {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {}
    };
    live.add(stop);
    p.on("close", (code) => {
      live.delete(stop);
      const s = Math.round((Date.now() - t0) / 1000);
      if (code === 0) return resolve({ killed: false, s });
      let by = bundled ? (out.trim().split("\n").at(-1) ?? "") : "";
      if (!bundled) try {
        const r = JSON.parse(out.slice(out.indexOf("{")));
        const file = r.testResults.find((f) => f.status === "failed");
        const bad = file?.assertionResults.find((a) => a.status === "failed");
        by = bad ? `${opt.suite === "stress" ? "" : `${bad.title}: `}${bad.failureMessages[0]?.split("\n")[0]}` : (file?.message ?? "");
      } catch {}
      resolve({ killed: true, s, by: (by || err.trim().split("\n").at(-1) || "no answer within the CPU limit").replaceAll(dir, "").slice(0, 260) });
    });
  });
}

const live = new Set();
const spaces = [];
const cleanup = () => {
  for (const stop of live) stop();
  for (const { base } of spaces.splice(0)) rmSync(base, { recursive: true, force: true });
};
process.on("exit", cleanup);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

const done = opt.json && existsSync(opt.json) ? JSON.parse(readFileSync(opt.json, "utf8")) : {};
const queue = chosen.filter((m) => !done[m.id]);
await Promise.all(
  Array.from({ length: Math.min(Number(opt.workers), queue.length) }, async (_, i) => {
    const w = workspace();
    spaces.push(w);
    if (i === 0) {
      // Without a mutant the tests must pass, or every kill would be worthless.
      const base = await test(w.dir);
      if (base.killed) throw new Error(`the tests fail without a mutant: ${base.by}`);
    }
    for (;;) {
      const m = queue.shift();
      if (!m) return;
      const changed = apply(m);
      for (const [file, text] of changed) writeFileSync(join(w.dir, "src/core", file), text);
      const r = await test(w.dir);
      for (const file of changed.keys()) writeFileSync(join(w.dir, "src/core", file), source(file));
      done[m.id] = { inv: m.inv, what: m.what, ...r };
      console.log(`${r.killed ? "killed  " : "SURVIVED"} ${String(r.s).padStart(4)} s  ${m.id}: ${m.what}${r.killed ? `\n                   ${r.by}` : ""}`);
      if (opt.json) writeFileSync(opt.json, JSON.stringify(done, null, 1));
    }
  }),
);

const results = chosen.map((m) => [m, done[m.id]]);
const alive = results.filter(([, r]) => !r.killed);
console.log(`\n${results.length - alive.length} of ${results.length} killed`);
const surprise = alive.filter(([m]) => !survivors[m.id]);
for (const [m] of alive) console.log(`survived: ${m.id}${survivors[m.id] ? ` (known: ${survivors[m.id]})` : ""}`);
process.exitCode = surprise.length && !opt.auto ? 1 : 0;
