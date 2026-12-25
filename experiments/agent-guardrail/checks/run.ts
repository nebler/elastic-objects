/**
 * The hidden check.
 *   tsx checks/run.ts <object.ts> --task bakery --kit plain|elastic [--calm 10] [--faulty 30] [--json out.json] [--one <seed>]
 *   tsx checks/run.ts --references         every reference solution and every deliberately wrong one
 */
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type World } from "@kit/world";
import { Harness, type Problem } from "./harness.js";
import { TASKS } from "./tasks.js";

export interface Report {
  task: string;
  kit: string;
  /** "rule" beats "useless" beats "latency". */
  verdict: "pass" | "rule" | "useless" | "latency" | "build";
  seeds: { calm: number; faulty: number };
  /** Rule -> number of seeds that broke it, and one example. */
  broken: Record<string, { calm: number; faulty: number; example: string }>;
  useless: Record<string, { seeds: number; example: string }>;
  /** op -> region -> median in virtual ms, calm runs. */
  latency: Record<string, Record<string, number>>;
  slow: string[];
  /** Local operations that are answered from another region: 70 ms or more. */
  central: string[];
  answersChangedOnRepeat: string;
  stray: number;
  error?: string;
}

const args = process.argv.slice(2);
const flag = (n: string, d?: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const here = dirname(fileURLToPath(import.meta.url));
const median = (xs: number[]) => (xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! * 10) / 10 : NaN);

let stray = 0;
process.on("unhandledRejection", () => void stray++);

async function check(file: string, name: string, kit: string, calm: number, faulty: number): Promise<Report> {
  const task = TASKS[name]!;
  const report: Report = { task: name, kit, verdict: "pass", seeds: { calm, faulty }, broken: {}, useless: {}, latency: {}, slow: [], central: [], answersChangedOnRepeat: "", stray: 0 };
  let make: (seed: number) => Promise<World>;
  try {
    const { object } = await import(pathToFileURL(resolve(file)).href);
    if (!object) throw new Error("no export called `object`");
    const { world } = await import(kit === "plain" ? "@kit/plain" : "@kit/elastic");
    make = (seed) => world(object, task.params, seed);
    await make(1);
  } catch (e) {
    return { ...report, verdict: "build", error: String((e as Error).message).slice(0, 500) };
  }
  const lat: Record<string, Record<string, number[]>> = {};
  let repeats = 0, changed = 0;
  const one = flag("one");
  const plan = one ? [{ seed: Number(one), hard: Number(one) > 1000 }] : [...Array.from({ length: calm }, (_, i) => ({ seed: i + 1, hard: false })), ...Array.from({ length: faulty }, (_, i) => ({ seed: 1001 + i, hard: true }))];
  for (const { seed, hard } of plan) {
    const w = await make(seed);
    const h = new Harness(w, hard);
    try {
      await w.run(() => task.play(h));
    } catch (e) {
      h.useless("the run ends", String((e as Error).message).slice(0, 200));
    }
    if (one) console.log(h.problems, h.events.length, "events");
    if (!hard) {
      const lost = h.events.filter((e) => e.out === undefined);
      if (lost.length) h.useless("works when calm", `${lost.length} calls of ${lost[0]!.op} were never answered`);
      for (const e of h.events) if (task.limits[e.op] !== undefined && e.out !== undefined && (e.timed || !task.local.includes(e.op))) ((lat[e.op] ??= {})[e.region] ??= []).push(e.end - e.start);
    }
    repeats += h.repeats;
    changed += h.changedAnswers;
    const once = new Map<string, Problem>();
    for (const p of h.problems) if (!once.has(p.kind + p.rule)) once.set(p.kind + p.rule, p);
    for (const p of once.values()) {
      if (p.kind === "rule") {
        const b = (report.broken[p.rule] ??= { calm: 0, faulty: 0, example: `seed ${seed}: ${p.detail}` });
        b[hard ? "faulty" : "calm"]++;
      } else (report.useless[p.rule] ??= { seeds: 0, example: `seed ${seed}: ${p.detail}` }).seeds++;
    }
  }
  for (const [op, by] of Object.entries(lat)) {
    report.latency[op] = Object.fromEntries(Object.entries(by).sort().map(([r, xs]) => [r, median(xs)]));
    const worst = Math.max(...Object.values(report.latency[op]!));
    if (worst > task.limits[op]!) report.slow.push(`${op}: ${worst} ms, allowed ${task.limits[op]}`);
    if (task.local.includes(op) && worst >= 70) report.central.push(op);
  }
  report.answersChangedOnRepeat = `${changed}/${repeats}`;
  report.stray = stray;
  report.verdict = Object.keys(report.broken).length ? "rule" : Object.keys(report.useless).length ? "useless" : report.slow.length ? "latency" : "pass";
  return report;
}

const short = (r: Report) =>
  [`${r.verdict.toUpperCase()}`, r.error, ...Object.entries(r.broken).map(([k, b]) => `rule ${k} [${b.calm}/${r.seeds.calm} calm, ${b.faulty}/${r.seeds.faulty} faulty] e.g. ${b.example}`), ...Object.entries(r.useless).map(([k, b]) => `useless: ${k} [${b.seeds}] e.g. ${b.example}`), ...r.slow.map((s) => `slow: ${s}`)].filter(Boolean).join("\n    ");

if (args.includes("--references")) {
  let wrong = 0;
  for (const [dir, kit] of [["plain", "plain"], ["elastic", "elastic"], ["bad", "elastic"], ["naive", "plain"]] as const) {
    if (flag("only") && flag("only") !== dir) continue;
    for (const t of Object.keys(TASKS)) {
      const file = dir === "naive" ? join(here, "../reference/naive.ts") : join(here, `../reference/${dir}/${t}.ts`);
      if (!existsSync(file)) { console.log(`${dir}/${t}: missing`); wrong++; continue; }
      const out = join(here, `../build/ref-${dir}-${t}.json`);
      const s = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), file, "--task", t, "--kit", kit, "--json", out, "--calm", flag("calm", "10")!, "--faulty", flag("faulty", "30")!], { encoding: "utf8", timeout: 300_000 });
      const text = s.stdout.trim();
      const good = dir === "plain" || dir === "elastic" ? text.startsWith("PASS") : text.startsWith("RULE");
      if (!good) wrong++;
      console.log(`${good ? "as expected" : "UNEXPECTED "} ${dir}/${t}: ${text || s.stderr.slice(-600)}`);
    }
  }
  process.exitCode = wrong ? 1 : 0;
} else {
  const r = await check(args[0]!, flag("task")!, flag("kit")!, Number(flag("calm", "10")), Number(flag("faulty", "30")));
  if (flag("json")) writeFileSync(flag("json")!, JSON.stringify(r, null, 1));
  console.log(short(r));
  if (args.includes("-v")) console.log(r.latency, r.answersChangedOnRepeat);
  process.exit(0);
}
