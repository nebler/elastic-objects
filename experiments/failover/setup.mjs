/**
 * Builds the patched runtime in `build/`: the runtime as of BASE, plus the new
 * files in `core/`, plus `core.patch` for the existing ones.
 * `--save` writes `core.patch` and `core/` from what is in `build/`.
 * `--force` throws unsaved changes in `build/` away.
 */
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "322d6dd";
const here = dirname(fileURLToPath(import.meta.url));
const build = join(here, "build");
const pristine = join(build, ".base");
const NEW = ["vault.ts", "quorum.ts"];
const sh = (cmd, cwd = here) => execSync(cmd, { cwd, encoding: "utf8", maxBuffer: 1 << 26 });

function diff() {
  try {
    return execFileSync("diff", ["-ruN", ...NEW.flatMap((f) => ["-x", f]), ".base/src", "src"], { cwd: build, encoding: "utf8" });
  } catch (e) {
    if (e.status !== 1) throw e;
    return e.stdout.replace(/^diff .*\n/gm, "").replace(/^(---|\+\+\+) (\S+).*$/gm, (_, a, f) => `${a} ${f.replace(/^\.base\/src/, "a/src").replace(/^src/, "b/src")}`);
  }
}

if (process.argv.includes("--save")) {
  writeFileSync(join(here, "core.patch"), diff());
  mkdirSync(join(here, "core"), { recursive: true });
  for (const f of NEW) copyFileSync(join(build, "src/core", f), join(here, "core", f));
  console.log("saved core.patch and core/");
} else {
  const patch = existsSync(join(here, "core.patch")) ? readFileSync(join(here, "core.patch"), "utf8") : "";
  const same = existsSync(pristine) && diff() === patch && NEW.every((f) => existsSync(join(build, "src/core", f)) && existsSync(join(here, "core", f)) && readFileSync(join(build, "src/core", f), "utf8") === readFileSync(join(here, "core", f), "utf8"));
  if (same && !process.argv.includes("--force")) process.exit(0);
  if (existsSync(pristine) && !process.argv.includes("--force")) {
    console.error("build/ differs from core.patch: run `npm run patch` to keep the changes, or `node setup.mjs --force` to drop them");
    process.exit(1);
  }
  rmSync(build, { recursive: true, force: true });
  mkdirSync(pristine, { recursive: true });
  const root = sh("git rev-parse --show-toplevel").trim();
  sh(`git archive ${BASE} runtime/src runtime/test runtime/examples runtime/README.md runtime/CONTRACT.md | tar -x --strip-components=1 -C "${build}"`, root);
  sh(`git archive ${BASE} runtime/src | tar -x --strip-components=1 -C "${pristine}"`, root);
  if (patch) execFileSync("patch", ["-p1", "-s", "-i", join(here, "core.patch")], { cwd: build });
  for (const f of existsSync(join(here, "core")) ? readdirSync(join(here, "core")) : []) copyFileSync(join(here, "core", f), join(build, "src/core", f));
}
