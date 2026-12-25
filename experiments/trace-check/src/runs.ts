/**
 * Seeded runs of the real core with the faults of the failover harness, each checked against the model.
 *
 *   tsx src/runs.ts FROM N [--ms 40000] [--host] [--strict] [--json file]
 *
 * --host    pass the error of a failed node on to its callers, as the Durable Object host does.
 *           The simulator says only "crashed".
 * --strict  stop at the first difference, also if the checker knows it
 */
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { stress } from "../build/src/stress.js";
import { World } from "../build/src/world.js";
import { type Allowance, Checker, type Finding } from "./check.js";

export interface RunOptions { seed: number; ms?: number; host?: boolean; strict?: boolean; log?: string[]; tweak?: (w: World) => void }

export async function checkedRun(o: RunOptions) {
  let c!: Checker;
  let world!: World;
  const allow: Allowance[] = o.strict ? [] : ["reused ballot", "late promise of a ballot that lost"];
  const r = await stress({
    seed: o.seed, ms: o.ms ?? 40_000,
    tweak: (w) => {
      world = w;
      record(w, (e) => c.on(e), o.host);
      c = new Checker((w.config.failover.vaults as string[]).map((v) => `Budget/vault/${v}`), new Set(allow), o.log);
      o.tweak?.(w);
    },
  }).catch((e: Error) => e);
  c.finish();
  const problems = r instanceof Error ? [r.message] : r.x.problems;
  return { c, problems, acked: r instanceof Error ? 0 : Object.values(r.x.acked).reduce((a, b) => a + b, 0), world };
}

/** Send every event of this world to `on`. Must be called before the first node starts. */
export function record(w: World, on: (e: any) => void, host = false) {
  (w as any).trace = (e: any) => on({ ...e, at: w.clock.now() });
  const call = w.call.bind(w);
  w.call = async (region, op, id, x) => {
    const out = await call(region, op, id, x);
    on({ t: "told", at: w.clock.now(), op, id, out });
    return out;
  };
  if (host)
    w.crash = (name: string, downMs?: number) => {
      const why = (w as any).nodes.get(name)?.journal?.failure as Error | undefined;
      if (why) for (const reject of (w as any).lives.get(name).kill) reject(new Error(why.message));
      World.prototype.crash.call(w, name, downMs);
    };
}

if (/runs\.(ts|mjs)$/.test(process.argv[1] ?? "")) {
  const { values: v, positionals: p } = parseArgs({ allowPositionals: true, options: { ms: { type: "string" }, host: { type: "boolean" }, strict: { type: "boolean" }, json: { type: "string" } } });
  const [from = 1, n = 5] = p.map(Number);
  const sum = { runs: 0, events: 0, acked: 0, stopped: 0, harness: 0, steps: {} as Record<string, number>, notes: {} as Record<string, number>, findings: {} as Record<string, { runs: number; times: number; first: Finding & { seed: number } }> };
  const add = (to: Record<string, number>, x: Record<string, number>) => { for (const k in x) to[k] = (to[k] ?? 0) + x[k]; };
  for (let seed = from; seed < from + n; seed++) {
    const { c, problems, acked } = await checkedRun({ seed, ms: v.ms ? Number(v.ms) : undefined, host: v.host, strict: v.strict });
    sum.runs++, (sum.events += c.events), (sum.acked += acked), (sum.stopped += +c.stopped), (sum.harness += +(problems.length > 0));
    add(sum.steps, c.seen), add(sum.notes, c.notes);
    const mine = new Set<string>();
    for (const f of c.findings) {
      const s = (sum.findings[f.kind] ??= { runs: 0, times: 0, first: { ...f, seed } });
      s.times++;
      if (!mine.has(f.kind)) mine.add(f.kind), s.runs++;
      if (f.event < s.first.event) s.first = { ...f, seed };
    }
    if (c.stopped || problems.length) console.error(`seed ${seed}: ${JSON.stringify(c.findings.at(-1) ?? null)} ${problems.slice(0, 2).join("; ").slice(0, 300)}`);
  }
  const text = JSON.stringify(sum, null, 1);
  if (v.json) writeFileSync(v.json, text);
  else console.log(text);
}
