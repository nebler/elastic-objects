/** npm test     `policy: "fixed"` in the patched runtime gives today's numbers, to the last digit */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { work } from "../setup.mjs";

const run = (tsconfig) => promisify(execFile)("node_modules/.bin/tsx", ["--tsconfig", tsconfig, "tests/print.ts"], { maxBuffer: 1 << 24 });
const [today, patched] = (await Promise.all([run("tsconfig.json"), run(join(process.env.RUNTIME_DIR ?? work, "tsconfig.json"))])).map((r) => r.stdout.trim().split("\n"));
const bad = today.filter((l, i) => l !== patched[i]);
if (bad.length || today.length !== patched.length || today.length !== 18) {
  bad.slice(0, 3).forEach((l) => console.log(l, "\n", patched[today.indexOf(l)]));
  throw new Error(`${bad.length} of ${today.length} runs differ`);
}
console.log(`same: ok, ${today.length} runs`);
