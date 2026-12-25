/**
 * How many runs does each scheduler need to kill a mutant?
 *
 *   node measure.mjs sample                      draw the sample (fixed: seed 20261225) and print it
 *   node measure.mjs run <set> <runs> <from> [schedulers] [minutes]
 *
 *   node measure.mjs table                       the results as Markdown
 *
 * <set>: `none` (no mutant: must pass), `known` (known.mjs), `sample`, `blind` (blind.mjs), or ids with commas.
 * One process at a time. Results go to results.json, and what is there is not run again.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT ?? join(HERE, "work/runtime");
const { buildSync, build } = createRequire(join(ROOT, "package.json"))("esbuild");
const { curated } = await import(pathToFileURL(join(ROOT, "mutants/curated.mjs")).href);
const { survivors } = await import(pathToFileURL(join(ROOT, "mutants/known.mjs")).href);

const { blind } = await import("./blind.mjs");
const mutants = [...curated, ...blind];

/** mulberry32, as in src/core/clock.ts */
const seeded = (a) => () => {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const sample = (() => {
  const r = seeded(20261225);
  const from = curated.map((m) => m.id).filter((id) => !survivors[id]);
  return Array.from({ length: 30 }, () => from.splice(Math.floor(r() * from.length), 1)[0]);
})();

/** Every edit must apply before a long run starts. */
for (const x of mutants) for (const [file, a] of x.edits) if (readFileSync(join(ROOT, "src/core", file), "utf8").split(a).length !== 2) throw new Error(`${x.id} does not apply`);

const [cmd, set, runs = "30", from = "1", scheds = "random,pct,aimed,fork", minutes = "1000"] = process.argv.slice(2);
if (cmd === "sample") console.log(sample.join("\n")), process.exit(0);

const FILE = join(HERE, "results.json");
const results = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
if (cmd === "table") {
  const all = ["random", "pct", "aimed", "fork"];
  const show = (title, ids, n) => {
    // "crash": the process ended by itself, not by a check. The one there is, happens without the mutant as well (finding 7).
    const at = (id, k) => ((x) => (x === "crash" ? null : x))(results[`${id} ${k} ${from}+${n}`]?.at);
    const kinds = results[`${ids[0]} pct ${from}+${n}`] ? all : ["random"];
    const full = ids.filter((id) => kinds.every((k) => at(id, k) !== undefined));
    if (!full.length) return;
    console.log(`\n**${title}** (${full.length} of ${ids.length} run, at most ${n} runs each)\n\n| Mutant | ${kinds.join(" | ")} |\n|---|${"---|".repeat(kinds.length)}`);
    for (const id of full) console.log(`| \`${id}\` | ${kinds.map((k) => at(id, k) ?? "–").join(" | ")} |`);
    const nr = (id, k) => (typeof at(id, k) === "number" ? at(id, k) : n);
    const row = (name, f) => console.log(`| ${name} | ${kinds.map(f).join(" | ")} |`);
    row("**killed**", (k) => full.filter((id) => at(id, k) !== null).length);
    row("**runs spent**", (k) => full.reduce((a, id) => a + nr(id, k), 0));
    row("**median**", (k) => full.map((id) => (at(id, k) === null ? Infinity : nr(id, k))).sort((a, b) => a - b)[Math.floor((full.length - 1) / 2)]);
    row("**sooner / later than random**", (k) => (k === "random" ? "" : `${full.filter((id) => (at(id, k) ?? 1e9) < (at(id, "random") ?? 1e9)).length} / ${full.filter((id) => (at(id, k) ?? 1e9) > (at(id, "random") ?? 1e9)).length}`));
    row("**CPU, s**", (k) => full.reduce((a, id) => a + results[`${id} ${k} ${from}+${n}`].cpu, 0).toFixed(0));
  };
  show("No mutant: must survive", ["none"], 60);
  show("Sample of 30", sample, 30);
  show("Known survivors", Object.keys(survivors), 40);
  show("Blind spots", blind.map((m) => m.id), 15);
  // The repetition, and what taking turns gives: exact, because each run depends only on its seed and its scheduler.
  console.log("\n**Random and aimed, both campaigns** (30 mutants, at most 30 runs each)\n\n| From seed | | random | aimed | in turn |\n|---|---|---|---|---|");
  for (const f of [1, 1001]) {
    const both = sample.map((id) => ["random", "aimed"].map((k) => results[`${id} ${k} ${f}+30`]?.at ?? 1e9)).map(([r, a]) => [r, a, Math.min(2 * r - 1, 2 * a)]);
    console.log(`| ${f} | killed | ${[0, 1, 2].map((i) => both.filter((x) => x[i] <= 30).length).join(" | ")} |`);
    console.log(`| | runs spent | ${[0, 1, 2].map((i) => both.reduce((a, x) => a + Math.min(30, x[i]), 0)).join(" | ")} |`);
  }
  process.exit(0);
}
const tmp = mkdtempSync(join(tmpdir(), "see-more-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

async function bundle(id) {
  const texts = new Map();
  for (const [file, a, b] of id === "none" ? [] : mutants.find((m) => m.id === id).edits) {
    const text = texts.get(file) ?? readFileSync(join(ROOT, "src/core", file), "utf8");
    if (text.split(a).length !== 2) throw new Error(`${id} does not apply`);
    texts.set(file, text.replace(a, () => b));
  }
  const out = join(tmp, `${id}.mjs`);
  await build({
    entryPoints: [join(ROOT, "test/stress/cli.ts")], outfile: out, bundle: true, platform: "node", format: "esm", logLevel: "error",
    plugins: [{ name: "mutant", setup: (b) => b.onLoad({ filter: /src\/core\/[a-z]+\.ts$/ }, ({ path }) => (texts.has(basename(path)) ? { contents: texts.get(basename(path)), loader: "ts" } : undefined)) }],
  });
  return out;
}

const end = Date.now() + Number(minutes) * 60_000;
for (const id of set === "known" ? Object.keys(survivors) : set === "sample" ? sample : set === "blind" ? blind.map((m) => m.id) : set.split(",")) {
  let file;
  for (const sched of scheds.split(",")) {
    const key = `${id} ${sched} ${from}+${runs}`;
    if (results[key]) continue;
    if (Date.now() > end) process.exit(0);
    file ??= await bundle(id);
    // A limit on CPU time, as run.mjs has: a busy machine must not kill mutants.
    const p = spawnSync("/bin/sh", ["-c", 'ulimit -t 400; /usr/bin/time -p nice -n 10 "$0" "$@"', process.execPath, "--max-old-space-size=1500", file], { env: { ...process.env, SCHED: sched, SEEDS: runs, FROM: from, KEEP_GOING: "" }, encoding: "utf8" });
    const cpu = [...p.stderr.matchAll(/^(?:user|sys) ([\d.]+)/gm)].reduce((a, m) => a + Number(m[1]), 0);
    const line = p.stdout.split("\n").find((l) => /^run \d+:/.test(l));
    const unmet = /^nothing was counted/m.test(p.stdout);
    results[key] = p.status === 0 || (!line && unmet) ? { at: null, cpu } : { at: line ? Number(/^run (\d+)/.exec(line)[1]) : "crash", cpu, by: (line ?? p.stdout + p.stderr).replaceAll(tmp, "").slice(0, 330) };
    writeFileSync(FILE, JSON.stringify(results, null, 1));
    console.log(`${key}: ${results[key].at ?? "survived"} (${cpu.toFixed(0)} s CPU) ${results[key].by?.slice(0, 160) ?? ""}`);
  }
}
