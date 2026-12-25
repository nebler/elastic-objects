/** Every system of this experiment by name, and one measured run. */
import { SYSTEMS as ATLAS, type Row } from "../../atlas/src/run.js";
import { drive } from "../../atlas/src/drive.js";
import { ElasticSystem } from "../../atlas/src/elastic.js";
import type { Logic } from "../../atlas/src/rivals.js";
import type { Load, Workload } from "../../atlas/src/workloads.js";
import { type System, ZERO } from "../../atlas/src/world.js";
import { type Control, type Options, Parts, RULE, Single } from "./controls.js";

/** Like the atlas's standard designs, the controls are told how many read copies a region needs at its peak. */
export const perRegion = (l: Load) => Math.max(1, Math.ceil((l.rate * 0.7) / 600));
const mover = { move: RULE };
const both = (l: Load): Partial<Options> => ({ move: RULE, copies: perRegion(l) });

const partCap = (l: Load, n: number) => Math.round(((l.rate * l.ms) / n / 1000) * 0.4 * 0.7);
/** One part of the item drop: the atlas's code for a smaller stock, with its own range of item numbers. */
const economyPart = (w: Workload, l: Load, i: number, n: number) => (): Logic => {
  const first = i * partCap(l, n);
  const logic = w.logic({ rate: l.rate, ms: l.ms / n });
  return {
    apply(m, a, now) {
      const out = logic.apply(m, a.item === undefined ? a : { ...a, item: String(Number(a.item) - first) }, now);
      return m === "mint" && out.value.item !== null ? { ...out, value: { item: String(first + Number(out.value.item)) } } : out;
    },
    final: () => Object.fromEntries(Object.entries(logic.final()).map(([k, v]) => [String(first + Number(k)), v])),
  };
};
const hash = (s: string) => {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
};

export const CONTROLS: Record<string, (w: Workload, l: Load, seed: number) => Control> = {
  mover: (w, l, s) => new Single(s, w, l, mover),
  replicas: (w, l, s) => new Single(s, w, l, { copies: perRegion(l) }),
  both: (w, l, s) => new Single(s, w, l, both(l)),
  // The same with 0.05 ms per call, so 20,000 calls a second, like the atlas's `fast`.
  "fast mover": (w, l, s) => new Single(s, w, l, mover, 0.05),
  "fast replicas": (w, l, s) => new Single(s, w, l, { copies: 1 }, 0.05),
  "fast both": (w, l, s) => new Single(s, w, l, { move: RULE, copies: 1 }, 0.05),
  // Several objects, each a moving writer with one read copy per region.
  parts: (w, l, s) => {
    const o = { move: RULE, copies: 1 };
    if (w.name === "game economy")
      return new Parts(s, [0, 1, 2, 3].map((i) => economyPart(w, l, i, 4)), "item", o, (_, a) => (a.item === undefined ? null : Math.floor(Number(a.item) / partCap(l, 4))), (_, v) => v.item === null);
    if (w.name === "promo code")
      return new Parts(s, [0, 1, 2, 3, 4].map(() => () => w.logic({ rate: l.rate, ms: l.ms / 5 })), "left", o, (_, a) => (a?.user === undefined ? null : hash(a.user) % 5), () => false);
    throw new Error(`no parts for ${w.name}`);
  },
};
export const hasParts = (w: Workload, l: Load) => l.rate === 3000 && ["game economy", "promo code"].includes(w.name);
export const ELASTIC: Record<string, (w: Workload, l: Load, seed: number) => System> = {
  tuned: ATLAS.tuned!,
  shipped: ATLAS.shipped!,
  // The same machine as the fast controls, so that those are compared like with like.
  "fast elastic": (w, l, s) => new ElasticSystem(w.def, s, { ...w.tuned, cpuMs: { read: 0.05, merge: 0.05, exclusive: 0.05 } as any }, w.params(l), w.shape),
  "fast shipped": (w, l, s) => new ElasticSystem(w.def, s, { cpuMs: { read: 0.05, merge: 0.05, exclusive: 0.05 } as any }, w.params(l), w.shape),
};

/** What p50 and p99 hide. After the first five seconds, answered calls only. */
export interface Tail {
  mean: number;
  p75: number;
  p90: number;
  p95: number;
  /** Mean by the caller's region. */
  regions: Record<string, number>;
}
export interface ControlRow extends Row {
  tails?: Record<string, Tail>;
  moves?: string[];
  /** The oldest that a write was when a read copy got it, in ms. */
  worstLag?: number;
}

const round = (_: string, v: unknown) => (typeof v === "number" ? Number(v.toPrecision(5)) : v);
export const line = (r: ControlRow) => JSON.stringify(r, round);

export async function run(w: Workload, l: Load, system: string, seed: number, sys: System, elastic: boolean): Promise<ControlRow> {
  const row: ControlRow = { workload: w.name, rate: l.rate, system, seed };
  const seen = new Map<string, Map<string, number[]>>();
  const call = sys.call.bind(sys);
  sys.call = async (region, m, a) => {
    const t0 = sys.clock.now();
    const ans = await call(region, m, a);
    if (ans.ok && t0 >= ZERO + 5000) {
      const by = seen.get(m) ?? new Map<string, number[]>();
      seen.set(m, by);
      const xs = by.get(region) ?? [];
      by.set(region, xs);
      xs.push(sys.clock.now() - t0);
    }
    return ans;
  };
  try {
    row.result = await drive(sys, w, l, seed, elastic);
  } catch (e) {
    row.failed = String((e as Error).stack ?? e).slice(0, 600);
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  row.tails = {};
  for (const m of Object.keys(row.result?.methods ?? {})) {
    const by = seen.get(m)!;
    const all = [...by.values()].flat().sort((a, b) => a - b);
    const p = (q: number) => all[Math.floor(q * all.length)]!;
    row.tails[m] = { mean: mean(all), p75: p(0.75), p90: p(0.9), p95: p(0.95), regions: Object.fromEntries([...by].sort().map(([r, xs]) => [r, mean(xs)])) };
  }
  const objects = (sys as Partial<Control>).objects;
  if (objects) {
    row.moves = objects.flatMap((o) => o.moves.map((x) => `${((x.at - ZERO) / 1000).toFixed(1)}s ${x.to} ${x.pauseMs.toFixed(0)}ms`));
    row.worstLag = Math.max(...objects.map((o) => o.worstLag));
  }
  return row;
}

export const words = (r: ControlRow) => {
  const x = r.result;
  if (!x) return `${r.workload} ${r.rate}/s ${r.system} #${r.seed}: FAILED ${r.failed}`;
  const ms = (n: number) => (n >= 20 ? n.toFixed(0) : n.toFixed(1));
  const lat = Object.entries(x.methods).map(([m, v]) => `${m} ${ms(v.p50)}/${ms(r.tails![m]!.p90)}/${ms(v.p99)} avg ${ms(r.tails![m]!.mean)}`).join("; ");
  const parts = [
    `${r.workload} ${r.rate}/s ${r.system} #${r.seed}: ok ${(100 * x.answered).toFixed(1)}% ${lat} $${x.dollarsPerMillion.toFixed(2)}`,
    x.verdict.served !== undefined ? `served ${(100 * x.verdict.served).toFixed(1)}%` : "",
    x.verdict.stale !== undefined ? `stale ${(100 * x.verdict.stale).toFixed(1)}%` : "",
    x.verdict.broken.length ? `BROKEN: ${x.verdict.broken.join("; ")}` : "holds",
    x.end ?? "",
    r.moves?.length ? `moves ${r.moves.join(", ")}` : "",
    r.worstLag ? `lag ${r.worstLag.toFixed(0)}` : "",
    `${(x.realMs / 1000).toFixed(1)}s`,
    Object.keys(x.errors).length ? JSON.stringify(x.errors) : "",
  ];
  return parts.filter(Boolean).join(" ");
};
