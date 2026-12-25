/**
 * Makes `build/`, a copy of `experiments/failover` (the runtime as of BASE plus the failover patch)
 * with the recording hooks of `hooks.patch`. Nothing outside this directory changes.
 * `--save` writes `hooks.patch` from what is in `build/`.
 */
import { execFileSync, execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "322d6dd"; // as in ../failover/setup.mjs
const here = dirname(fileURLToPath(import.meta.url));
const failover = join(here, "../failover");
const out = join(here, "build");
const core = join(out, "build");

if (process.argv.includes("--save")) {
  let d = "";
  try {
    execFileSync("diff", ["-ru", "build/.plain/core", "build/build/src/core"], { cwd: here, encoding: "utf8" });
  } catch (e) {
    d = e.stdout.replace(/^diff .*\n/gm, "").replace(/^--- build\/\.plain\/(\S+).*$/gm, "--- a/src/$1").replace(/^\+\+\+ build\/build\/(\S+).*$/gm, "+++ b/$1");
  }
  writeFileSync(join(here, "hooks.patch"), d);
  console.log(`hooks.patch: ${d.split("\n").filter((l) => /^\+[^+]/.test(l)).length} lines added`);
} else {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(core, { recursive: true });
  const root = execSync("git rev-parse --show-toplevel", { cwd: here, encoding: "utf8" }).trim();
  execSync(`git archive ${BASE} runtime/src runtime/test runtime/examples runtime/README.md runtime/CONTRACT.md | tar -x --strip-components=1 -C "${core}"`, { cwd: root });
  execFileSync("patch", ["-p1", "-s", "-i", join(failover, "core.patch")], { cwd: core });
  cpSync(join(failover, "core"), join(core, "src/core"), { recursive: true });
  for (const d of ["src", "tests"]) cpSync(join(failover, d), join(out, d), { recursive: true });
  cpSync(join(core, "src/core"), join(out, ".plain/core"), { recursive: true });
  if (existsSync(join(here, "hooks.patch")) && readFileSync(join(here, "hooks.patch"), "utf8")) execFileSync("patch", ["-p1", "-s", "-i", join(here, "hooks.patch")], { cwd: core });
  if (!existsSync(join(out, "node_modules"))) symlinkSync("../node_modules", join(out, "node_modules"));
}
