/** Request streams, cut from two public traces (see prep.py). The same seed gives every system the same stream. */
import { readFileSync } from "node:fs";
import { type Rand, seeded } from "@rt/core/clock.js";
import type { Region } from "@rt/core/regions.js";
import { type Budget, REGIONS, type Request } from "./world.js";

interface Trace {
  t: number[];
  in: number[];
  out: number[];
}
const load = (name: string): Trace => JSON.parse(readFileSync(new URL(`../traces/${name}.json`, import.meta.url), "utf8"));
const cache: Record<string, Trace> = {};
const trace = (name: string) => (cache[name] ??= load(name));

/** Illustrative prices: $3 per million input tokens, $15 per million output tokens. A unit is $0.0001. */
const IN = 3 / 1e6 / 1e-4;
const OUT = 15 / 1e6 / 1e-4;
/** Longest answer in the Azure conversation trace, so `max_tokens` = 1,000 never cuts one. */
export const MAX_TOKENS = 1000;
const MEAN_OUT = 211;

/** Client weights of experiments/limits and experiments/simulation. */
export const WEIGHTS: Record<Region, number> = { "us-east": 0.35, "us-west": 0.15, eu: 0.3, asia: 0.15, sa: 0.05 };

export type Estimate = "exact" | "bound" | "guess";

export interface Spec {
  seed: number;
  seconds: number;
  /** Mean requests per second of one budget, all regions together. */
  rate: number;
  budgets?: number;
  /** Budget size as a fraction of what the run's requests really cost. */
  fill?: number;
  /** Or its absolute size, in units. */
  units?: number;
  weights?: Record<Region, number>;
  /** Overrides `weights` over time; `x` runs from 0 to 1. */
  weightsAt?: (x: number) => Record<Region, number>;
  /** Multiplies the rate over time. */
  rateAt?: (ms: number) => number;
  trace?: "azure-conv" | "burstgpt";
  /**
   * What is held before a call: its true cost ("exact", an oracle), input
   * plus the longest allowed answer ("bound"), or input plus an average
   * answer ("guess", which is too low for about a third of the calls).
   */
  estimate?: Estimate;
  /** Home regions instead of shared weights: budget i lives in one region, and this fraction of its requests comes from elsewhere. */
  roam?: number;
}

export interface Workload {
  requests: Request[];
  budgets: Budget[];
  seconds: number;
}

/** Arrival times with the trace's own pattern of gaps, stretched to the wanted rate, from a random place in it. */
function* replay(tr: Trace, rate: number, rand: Rand): Generator<{ t: number; in: number; out: number }> {
  const n = tr.t.length;
  const gap = (tr.t[n - 1]! - tr.t[0]!) / (n - 1);
  const stretch = 1000 / rate / gap;
  let i = Math.floor(rand() * n);
  for (let t = rand() * (1000 / rate); ; ) {
    yield { t, in: tr.in[i]!, out: Math.min(MAX_TOKENS, tr.out[i]!) };
    const j = (i + 1) % n;
    t += (j === 0 ? gap : tr.t[j]! - tr.t[i]!) * stretch;
    i = j;
  }
}

export function build(s: Spec): Workload {
  const rand = seeded(s.seed * 7919);
  const tr = trace(s.trace ?? "azure-conv");
  const ms = s.seconds * 1000;
  const nBudgets = s.budgets ?? 1;
  const requests: Request[] = [];
  const budgets: Budget[] = [];
  for (let b = 0; b < nBudgets; b++) {
    const key = `b${b}`;
    const mine: Request[] = [];
    const base = s.weights ?? WEIGHTS;
    const homeOf = (): Region => {
      let u = rand();
      for (const r of REGIONS) if ((u -= WEIGHTS[r]!) < 0) return r;
      return REGIONS[0]!;
    };
    const home = homeOf();
    const weights = (t: number): Record<Region, number> =>
      s.roam !== undefined
        ? Object.fromEntries(REGIONS.map((r) => [r, r === home ? 1 - s.roam! : s.roam! / (REGIONS.length - 1)]))
        : s.weightsAt
          ? s.weightsAt(t / ms)
          : base;
    // Each region replays its own stretch of the trace. Weights or rates that change thin a faster stream.
    const probes = Array.from({ length: 200 }, (_, i) => ((i + 0.5) / 200) * ms);
    const sum = (w: Record<Region, number>) => Object.values(w).reduce((x, y) => x + y, 0);
    for (const region of REGIONS) {
      const at = (t: number) => (s.rate * (s.rateAt?.(t) ?? 1) * (weights(t)[region] ?? 0)) / sum(weights(t));
      const peak = Math.max(...probes.map(at));
      if (peak <= 0) continue;
      for (const x of replay(tr, peak, rand)) {
        if (x.t >= ms) break;
        if (rand() >= at(x.t) / peak) continue;
        const input = x.in * IN;
        const actual = Math.max(1, Math.ceil(input + x.out * OUT));
        const est =
          s.estimate === "exact" ? actual : Math.max(1, Math.ceil(input + (s.estimate === "guess" ? MEAN_OUT : MAX_TOKENS) * OUT));
        // Assumed: 500 ms to the first token, 20 ms for each token.
        mine.push({ id: 0, t: x.t, region, key, est, actual, input: Math.min(actual, Math.ceil(input)), dur: 500 + 20 * x.out });
      }
    }
    if (!mine.length) continue;
    const cost = mine.reduce((x, r) => x + r.actual, 0);
    const shares = Object.fromEntries(REGIONS.map((r) => [r, mine.filter((m) => m.region === r).reduce((x, m) => x + m.actual, 0) / cost]));
    budgets.push({
      key,
      units: Math.max(1, Math.round(s.units ?? cost * (s.fill ?? 1))),
      home: REGIONS.reduce((x, r) => (shares[r]! > shares[x]! ? r : x)),
      shares,
      unitsPerSec: cost / s.seconds,
    });
    requests.push(...mine);
  }
  requests.sort((x, y) => x.t - y.t);
  requests.forEach((r, i) => (r.id = i));
  return { requests, budgets, seconds: s.seconds };
}
