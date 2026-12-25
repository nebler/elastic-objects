/**
 * Copies runtime/ and examples/ (one runtime test reads it) into the temporary directory, outside the checkout, and applies adaptive.patch there.
 * node setup.mjs [--save]     --save writes adaptive.patch from what is in the copy (`git diff` against the original)
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The commit that the patch was made for. */
const BASE = "0242e09";
const here = dirname(fileURLToPath(import.meta.url));
export const work = join(tmpdir(), "elastic-adaptive");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.env.RUNTIME_DIR ?? work;
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 26 });
  if (process.argv.includes("--save")) {
    git("add", "-A", "--", "runtime");
    writeFileSync(join(here, "adaptive.patch"), git("diff", "--cached", "--", "runtime"));
  } else {
    if (existsSync(dir)) throw new Error(`${dir} is there already: remove it to start again`);
    mkdirSync(dir);
    const tar = execFileSync("git", ["archive", BASE, "runtime", "examples"], { cwd: join(here, "../.."), maxBuffer: 1 << 28 });
    execFileSync("tar", ["x"], { cwd: dir, input: tar });
    cpSync(join(here, "../../runtime/node_modules"), join(dir, "runtime/node_modules"), { recursive: true, verbatimSymlinks: true });
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=x", "-c", "user.email=x@localhost", "commit", "-qm", "base");
    git("apply", join(here, "adaptive.patch"));
    writeFileSync(join(dir, "tsconfig.json"), `${JSON.stringify({ compilerOptions: { target: "es2022", module: "es2022", moduleResolution: "bundler", paths: { "@rt/*": ["./runtime/src/*"] } } })}\n`);
    console.log(`the patched runtime is in ${dir}`);
  }
}
