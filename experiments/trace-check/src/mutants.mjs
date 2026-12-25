/**
 * Breaks the core on purpose, one place at a time, and sees who notices: the tests made
 * from the model, the failover harness, and the trace checker on the harness's runs.
 *
 *   node src/mutants.mjs --list            the sample, without running anything
 *   node src/mutants.mjs [--part 1/2]      run it; tmp/mutants.PART.json (skips what is there)
 *                        [--generated] [--hand]  only that group (--hand ignores --part)
 *   node src/mutants.mjs --long --only ID,ID    the harness alone, 6 runs of 40 s; tmp/mutants-long.PART.json. The unchanged core is seeds 1 to 6 of results/runs-plain.json
 *
 * The sample is fixed by its seed: 60 generated changes in `quorum.ts` and `vault.ts` (the
 * generator of `runtime/mutants/auto.mjs`), every known survivor of `runtime/mutants/known.mjs`
 * that applies to this copy, and 20 of the other hand-written mutants that apply.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const core = join(here, "build/build/src/core");
const theirs = join(here, "../../runtime/mutants");
mkdirSync(join(here, "tmp"), { recursive: true });
const load = (f) => readFileSync(join(core, f), "utf8");

// The generator of the runtime, on the two files of the failover patch.
const auto = readFileSync(join(theirs, "auto.mjs"), "utf8").replace(/const FILES = \[.*\];/, 'const FILES = ["quorum.ts", "vault.ts"];');
writeFileSync(join(here, "tmp/auto.mjs"), auto);
const { automatic } = await import(pathToFileURL(join(here, "tmp/auto.mjs")));
const { curated } = await import(pathToFileURL(join(theirs, "curated.mjs")));
const { survivors } = await import(pathToFileURL(join(theirs, "known.mjs")));

function apply(m) {
  const out = {};
  for (const [f, from, to] of m.edits) {
    const text = out[f] ?? load(f);
    if (text.split(from).length !== 2) return null;
    out[f] = text.replace(from, () => to);
  }
  return out;
}
const pick = (xs, n) => {
  let x = 1;
  const a = xs.slice(), out = [];
  while (out.length < n && a.length) (x = (Math.imul(x, 1664525) + 1013904223) >>> 0), out.push(...a.splice(Math.floor((x / 2 ** 32) * a.length), 1));
  return out;
};
const generated = automatic(load, 60).filter((m) => !/this\.tell|deps\.trace|standing/.test(m.what)).map((m) => ({ ...m, group: "generated" }));
const known = curated.filter((m) => survivors[m.id]);
const knownHere = known.filter(apply).map((m) => ({ ...m, group: "known survivor" }));
const others = pick(curated.filter((m) => !survivors[m.id] && apply(m)), 20).map((m) => ({ ...m, group: "hand-written" }));
const all = [...generated, ...knownHere, ...others];
console.log(`${generated.length} generated; ${knownHere.length} of ${known.length} known survivors apply here; ${others.length} of the other hand-written ones`);
if (process.argv.includes("--list")) {
  for (const m of all) console.log(`${m.group}: ${m.id}: ${m.what}`);
  process.exit(0);
}

const [part, of] = (process.argv[process.argv.indexOf("--part") + 1] ?? "1/1").split("/").map(Number);
const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;
const file = join(here, `tmp/mutants.${part || 1}.json`);
const long = process.argv.includes("--long"); // the harness alone, 6 runs of 40 s, on what --only names
const done = !long && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};

async function run(m, tag) {
  const changed = m ? apply(m) : {};
  const out = join(here, `tmp/mutant-${tag}.mjs`);
  await build({
    entryPoints: [join(here, "src/judge.ts")], outfile: out, bundle: true, platform: "node", format: "esm", logLevel: "error",
    plugins: [{ name: "mutate", setup: (b) => b.onLoad({ filter: /build\/build\/src\/core\/[a-z]+\.ts$/ }, ({ path }) => { const f = path.split("/").at(-1); return changed[f] ? { contents: changed[f], loader: "ts" } : undefined; }) }],
  });
  const result = {};
  for (const suite of long ? ["long"] : ["model", "runs"]) {
    // A limit on CPU time, not on real time: a busy machine must not kill mutants.
    const p = spawnSync("/bin/sh", ["-c", `ulimit -t ${long ? 200 : 30}; exec nice -n 10 "$0" "$@"`, process.execPath, "--max-old-space-size=1200", out, suite], { encoding: "utf8" });
    const last = p.stdout.trim().split("\n").at(-1) ?? "";
    try {
      Object.assign(result, JSON.parse(last));
    } catch {
      const why = /OOM|heap out of memory/.test(p.stderr) ? "out of memory" : p.signal === "SIGXCPU" ? "stopped at the CPU limit" : p.stderr.split("\n").find((l) => /Error/.test(l))?.replaceAll(here, ".").slice(0, 160) ?? "stopped";
      for (const k of suite === "model" ? ["model"] : suite === "long" ? ["harness"] : ["harness", "checker"]) result[k] = `no result: ${why}`;
    }
  }
  return result;
}

const hand = process.argv.includes("--hand"); // only the hand-written ones, as part 3
const machine = process.argv.includes("--generated");
const mine = hand ? all.filter((m) => m.group !== "generated") : only ? all.filter((m) => only.includes(m.id)).filter((m, i) => i % (of || 1) === (part || 1) - 1) : all.filter((m, i) => i % (of || 1) === (part || 1) - 1 && (!machine || m.group === "generated"));
if (!long && !done["(none)"]) {
  done["(none)"] = { group: "unchanged", ...(await run(null, part)) };
  console.log("unchanged", JSON.stringify(done["(none)"]));
}
for (const m of mine) {
  if (done[m.id] && !only) continue;
  done[m.id] = { group: m.group, what: m.what, ...(await run(m, part)) };
  console.log(m.id, "|", m.what, "|", JSON.stringify(done[m.id]).slice(0, 500));
  if (long) writeFileSync(join(here, `tmp/mutants-long.${part || 1}.json`), JSON.stringify(done, null, 1));
  else if (!only) writeFileSync(file, JSON.stringify(done, null, 1));
}
