/**
 * Every number the site charts, copied from the repo's results files.
 * Nothing here is invented; each block names the file it comes from.
 */

// ---------------------------------------------------------------------------
// experiments/simulation/RESULTS.md (a discrete-event cost model, not a measurement)

/** §1 Throughput ceiling per logical object, ops/s. `null` capped = "≥64,000" (sweep cap). */
export const ceiling = {
  mixes: ["R100", "R90/C10", "C100", "R10/C80/X10", "R80/C15/X5", "R70/C10/X20", "R45/C5/X50", "X100"],
  /** exclusive fraction of each mix */
  x: [0, 0, 0, 0.1, 0.05, 0.2, 0.5, 1],
  A: [4000, 4000, 3000, 2000, 4000, 2000, 1500, 1000],
  B: [4000, 4000, 24000, 2000, 3000, 1000, 500, 250],
  C: [64000, 64000, 64000, 8000, 12000, 4000, 2000, 1000],
  E: [64000, 64000, 64000, 24000, 48000, 12000, 6000, 3000],
  capped: { C: [true, true, true, false, false, false, false, false], E: [true, true, true, false, false, false, false, false] },
};

/** §1 exclusive-cost sensitivity (X100 mix). fixed / logic split of a 1 ms exclusive op. */
export const xcost = [
  { split: "0.9 / 0.1", A: 1000, E: 8000 },
  { split: "0.7 / 0.3", A: 1000, E: 3000 },
  { split: "0.4 / 0.6", A: 1000, E: 1500 },
  { split: "0.1 / 0.9", A: 1000, E: 1000 },
];

/** §2 baseline hot key, p50 / p99 ms per client region. */
export const baseline = {
  regions: ["use", "usw", "eu", "ap", "sa"],
  A: [[3, 564], [70, 628], [81, 645], [160, 717], [123, 680]],
  C: [[3, 3], [3, 71], [3, 82], [3, 161], [3, 124]],
};

/** §3 skew sweep: hottest-key p99 ms (ok% < 100 noted). */
export const skew = {
  s: [0.6, 0.8, 1.0, 1.1, 1.2, 1.4],
  hotShare: [2.7, 6.5, 13, 18, 23, 34],
  A: [163, 163, 163, 166, 606, 1162],
  B: [165, 165, 182, 625, 1160, 1163],
  C: [125, 83, 83, 83, 83, 83],
  E: [125, 85, 85, 85, 85, 85],
};

/** §7 staleness vs gossip interval G (C, hot key). */
export const gossip = {
  G: [10, 25, 50, 100, 250, 1000],
  p50: [42, 47, 57, 84, 159, 510],
  p99: [89, 103, 125, 172, 312, 1035],
  visibility: [42, 48, 59, 83, 159, 530],
  cpu: [0.566, 0.561, 0.558, 0.556, 0.555, 0.554],
};

/** §6 continuation migration: exclusive-request p50 / p99 ms. */
export const cont = {
  k: [1, 2, 4, 8],
  A: [[79, 228], [159, 455], [320, 1082], [638, 1790]],
  D1KB: [[81, 230], [85, 235], [92, 279], [105, 254]],
};

/** Simulation's RTT table (ms). sim.py DEFAULT. */
export const simRtt: Record<string, number> = {
  "use|usw": 65, "use|eu": 75, "use|ap": 150, "use|sa": 115, "usw|eu": 140,
  "usw|ap": 105, "usw|sa": 175, "eu|ap": 210, "eu|sa": 190, "ap|sa": 260,
};

// ---------------------------------------------------------------------------
// experiments/elastic-prototype/RESULTS.md (measured, one loaded machine, threads in one process)

/** Experiment 1+2: speedup over the single-threaded baseline (CPU-normalized medians). */
export const speedup = {
  N: [1, 2, 4, 8],
  rows: [
    { mix: "90/9/1", amdahl: 9.0, elastic: [1.01, 1.99, 3.81, 7.88], split: 1.76 },
    { mix: "50/40/10", amdahl: 9.0, elastic: [1.13, 2.28, 4.09, 7.75], split: 1.73 },
    { mix: "10/85/5", amdahl: 9.0, elastic: [1.04, 2.1, 3.93, 7.78], split: 1.77 },
    { mix: "30/40/30", amdahl: 3.37, elastic: [1.42, 2.71, 2.8, 3.0], split: 1.77 },
    { mix: "10/10/80", amdahl: 1.25, elastic: [1.15, 1.14, 1.11, 1.09], split: 1.75 },
  ],
};

/** Experiment 3: migration pause (ms) by state size. */
export const migrate = {
  sizes: ["8 KiB", "1 MiB", "8 MiB", "32 MiB", "256 MiB"],
  bytes: [8 * 1024, 1024 ** 2, 8 * 1024 ** 2, 32 * 1024 ** 2, 256 * 1024 ** 2],
  stopCopy: [0.17, 0.5, 2.8, 10.3, 107],
  stopCopyNet: [0.31, 1.5, 9.7, 37, 322],
  preCopy: [0.15, 0.18, 0.17, 2.1, 3.1],
};

/** Experiment 2b: open-loop p99 below capacity (0.4x offered). */
export const tail = [
  { mix: "50/40/10", baseline: "14 µs", elastic: "2.4 ms" },
  { mix: "10/10/80", baseline: "8.4 µs", elastic: "940 µs" },
];

// ---------------------------------------------------------------------------
// demo/RESULTS.md (measured locally: wrangler dev, one workerd thread, injected RTT)

export const demoBench = [
  { mode: "plain", offered: 100, ok: 100, err: "0%", p50: 94, p99: 196 },
  { mode: "elastic", offered: 100, ok: 100, err: "0%", p50: 20, p99: 150 },
  { mode: "plain", offered: 200, ok: 200, err: "0%", p50: 113, p99: 206 },
  { mode: "elastic", offered: 200, ok: 200, err: "0%", p50: 15, p99: 38 },
  { mode: "plain", offered: 400, ok: 200, err: "50% overloaded", p50: 397, p99: 511 },
  { mode: "elastic", offered: 400, ok: 400, err: "0%", p50: 118, p99: 1129 },
  { mode: "plain", offered: 600, ok: 236, err: "61% overloaded", p50: 2045, p99: 2975 },
  { mode: "elastic", offered: 600, ok: 600, err: "0%", p50: 1970, p99: 2957 },
];

// ---------------------------------------------------------------------------
// runtime/src/core/regions.ts: imported directly, so the site always shows the runtime's real RTTs.
import { DEFAULT_REGIONS, DEFAULT_RTT_MS } from "../../../runtime/src/core/regions.ts";
export const REGIONS = DEFAULT_REGIONS as readonly string[];
export const RTT: Record<string, number> = DEFAULT_RTT_MS;
export const INTRA_RTT = 2;
export function rtt(a: string, b: string): number {
  if (a === b) return INTRA_RTT;
  return RTT[`${a}|${b}`] ?? RTT[`${b}|${a}`] ?? 150;
}

/** Approximate lat/lon for drawing the five regions on a globe. */
export const REGION_GEO: Record<string, [number, number]> = {
  "us-east": [38.9, -77.4],
  "us-west": [37.4, -122.0],
  eu: [50.1, 8.7],
  asia: [35.7, 139.7],
  sa: [-23.5, -46.6],
};

// runtime/src/core/node.ts defaults, imported directly.
export { DEFAULT_CONFIG as CONFIG } from "../../../runtime/src/core/node.ts";
