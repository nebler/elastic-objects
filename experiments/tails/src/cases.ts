/** Workloads. Tuning and reporting share no seed and no part of a trace. */
import type { Spec } from "@bench/workload.js";
import type { Options } from "@bench/drive.js";
import type { Faults } from "./net.js";

export interface Case { spec: Omit<Spec, "seed">; opts?: Options; seeds: number[]; faults?: Faults }
const upto = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
const tr = (t: string) => t as Spec["trace"];

const rich = (trace: string, seeds: number[], rate = 50): Case => ({ spec: { seconds: 75, rate, fill: 1.3, trace: tr(trace) }, opts: { warmMs: 15_000 }, seeds });
const poor = (trace: string, seeds: number[], rate = 50): Case => ({ spec: { seconds: 60, rate, fill: 0.7, trace: tr(trace) }, seeds });
/** The busy region moves every quarter of the run, as in the benchmark. */
const moving = (x: number) => Object.fromEntries(["us-east", "us-west", "eu", "asia", "sa"].map((r) => [r, r === ["asia", "eu", "us-east", "us-west"][Math.min(3, Math.floor(x * 4))] ? 0.8 : 0.05]));
const TUNE = upto(101, 4);
const REPORT = upto(201, 6);

export const SETS: Record<string, Record<string, Case>> = {
  /** For choosing. */
  tune: {
    "rich conv-a": rich("azure-conv-a", TUNE),
    "rich burst-a": rich("burstgpt-a", TUNE),
    "poor conv-a": poor("azure-conv-a", TUNE),
    "poor burst-a": poor("burstgpt-a", TUNE),
  },
  /** Other rates, still for choosing. */
  tune2: {
    "sale 2000/s": { spec: { seconds: 8, rate: 2000, fill: 0.6, trace: tr("azure-conv-a"), estimate: "exact" }, seeds: [101, 102] },
    "poor 5/s": { spec: { seconds: 200, rate: 5, fill: 0.7, trace: tr("azure-conv-a") }, seeds: TUNE },
    "rich 5/s": { spec: { seconds: 200, rate: 5, fill: 1.3, trace: tr("azure-conv-a") }, opts: { warmMs: 30_000 }, seeds: TUNE },
  },
  /** Faults between nodes: lost without a word, delivered twice, crashes. Callers reach their copy. */
  faults: {
    "lost 1%": { ...poor("azure-conv-a", TUNE), faults: { lost: 0.01, twice: 0.02 } },
    "lost 1% rich": { ...rich("azure-conv-a", TUNE), faults: { lost: 0.01, twice: 0.02 } },
    "crashes": { ...poor("azure-conv-a", TUNE), faults: { lost: 0.005, twice: 0.05, crashEvery: 4000, downMs: 1000 } },
  },
  /** Looked at once, when the choice was made. `code` is a trace that nobody has tuned anything on. */
  report: {
    "rich conv-b": rich("azure-conv-b", REPORT),
    "rich burst-b": rich("burstgpt-b", REPORT),
    "rich code": rich("azure-code", REPORT),
    "poor conv-b": poor("azure-conv-b", REPORT),
    "poor burst-b": poor("burstgpt-b", REPORT),
    "poor code": poor("azure-code", REPORT),
  },
  /** Other shapes, on the same held-out traces and seeds. */
  report2: {
    "sale 2000/s": { spec: { seconds: 8, rate: 2000, fill: 0.6, trace: tr("azure-conv-b"), estimate: "exact" }, seeds: REPORT.slice(0, 3) },
    "poor 200/s": { spec: { seconds: 30, rate: 200, fill: 0.7, trace: tr("azure-conv-b") }, seeds: REPORT.slice(0, 3) },
    "rich 5/s": { spec: { seconds: 200, rate: 5, fill: 1.3, trace: tr("azure-conv-b") }, opts: { warmMs: 30_000 }, seeds: REPORT },
    "poor 5/s": { spec: { seconds: 200, rate: 5, fill: 0.7, trace: tr("azure-conv-b") }, seeds: REPORT },
    "moving 90%": { spec: { seconds: 160, rate: 40, fill: 0.9, trace: tr("azure-conv-b"), weightsAt: moving }, seeds: REPORT.slice(0, 4) },
    cold: { spec: { seconds: 600, rate: 1 / 60, budgets: 200, roam: 0.01, units: 20_000, trace: tr("azure-conv-b") }, seeds: REPORT.slice(0, 2) },
  },
  /** Faults on held-out seeds and trace. */
  faults2: {
    "lost 1% poor": { ...poor("azure-conv-b", REPORT), faults: { lost: 0.01, twice: 0.02 } },
    "lost 1% rich": { ...rich("azure-conv-b", REPORT), faults: { lost: 0.01, twice: 0.02 } },
    "crashes poor": { ...poor("azure-conv-b", REPORT), faults: { lost: 0.005, twice: 0.05, crashEvery: 4000, downMs: 1000 } },
    "crashes code": { ...poor("azure-code", REPORT), faults: { lost: 0.005, twice: 0.05, crashEvery: 4000, downMs: 1000 } },
  },
  /** The benchmark's own first tables: its traces and seeds. Not held out: the tuning halves are part of them. */
  original: {
    "hot azure": { spec: { seconds: 75, rate: 50, fill: 1.3 }, opts: { warmMs: 15_000 }, seeds: upto(1, 5) },
    "hot burst": { spec: { seconds: 75, rate: 50, fill: 1.3, trace: "burstgpt" }, opts: { warmMs: 15_000 }, seeds: upto(1, 5) },
    "exhaust azure": { spec: { seconds: 60, rate: 50, fill: 0.7 }, seeds: upto(1, 3) },
    "exhaust burst": { spec: { seconds: 60, rate: 50, fill: 0.7, trace: "burstgpt" }, seeds: upto(1, 3) },
  },
};
