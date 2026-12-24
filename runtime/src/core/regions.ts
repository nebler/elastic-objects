/**
 * Regions and the latency between them.
 *
 * In production a region is a Durable Object location hint. In local dev
 * every object lives in one process, so the runtime *injects* the latency a
 * message would pay between two regions. Scale it down (e.g. 0.01) for tests.
 */

export type Region = string;

export const DEFAULT_REGIONS: Region[] = ["us-east", "us-west", "eu", "asia", "sa"];

/** Round-trip times in ms. Same-region RTT is `intraRttMs`. */
export const DEFAULT_RTT_MS: Record<string, number> = {
  "us-east|us-west": 65,
  "us-east|eu": 80,
  "us-east|asia": 150,
  "us-east|sa": 120,
  "us-west|eu": 140,
  "us-west|asia": 105,
  "us-west|sa": 175,
  "eu|asia": 210,
  "eu|sa": 190,
  "asia|sa": 260,
};

/** Maps DO location hints for a real deployment. */
export const LOCATION_HINTS: Record<string, string> = {
  "us-east": "enam",
  "us-west": "wnam",
  eu: "weur",
  asia: "apac",
  sa: "sam",
};

export interface LatencyOptions {
  regions?: Region[];
  rttMs?: Record<string, number>;
  intraRttMs?: number;
  /** Multiplies every delay. 1 = realistic, 0 = no injected latency. */
  scale?: number;
}

export class Latency {
  readonly regions: Region[];
  private rtt: Record<string, number>;
  private intra: number;
  readonly scale: number;

  constructor(opts: LatencyOptions = {}) {
    this.regions = opts.regions ?? DEFAULT_REGIONS;
    this.rtt = opts.rttMs ?? DEFAULT_RTT_MS;
    this.intra = opts.intraRttMs ?? 2;
    this.scale = opts.scale ?? 1;
  }

  /** Unscaled round-trip time between two regions, in ms. */
  rttMs(a: Region, b: Region): number {
    if (a === b) return this.intra;
    return this.rtt[`${a}|${b}`] ?? this.rtt[`${b}|${a}`] ?? 150;
  }

  /** Injected one-way delay, already scaled. */
  oneWayMs(a: Region, b: Region): number {
    return (this.rttMs(a, b) / 2) * this.scale;
  }

  /** The candidate region closest to `from` (ties broken by list order). */
  nearest(from: Region, candidates: Iterable<Region>): Region | undefined {
    let best: Region | undefined;
    let bestRtt = Infinity;
    for (const c of candidates) {
      const r = this.rttMs(from, c);
      if (r < bestRtt) [best, bestRtt] = [c, r];
    }
    return best;
  }
}
