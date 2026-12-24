// Load generator library for the flash-sale demo (see demo/CONTRACT.md).
// Drives one or more modes ("plain", "elastic") with the *same* op stream:
// every generated op is sent to every mode, so both sides see identical load.

import { HttpPool, type PoolResponse } from "./http-pool.ts";

export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"] as const;
export type Region = (typeof REGIONS)[number];
export type Mode = "plain" | "elastic";
export type OpKind = "read" | "join" | "buy";
export type Weights = Record<Region, number>;

export interface Mix {
  read: number;
  join: number;
  buy: number;
}

/** What a scenario asks for at time t (seconds since start). */
export interface Frame {
  rate: number; // total ops/s offered (per mode)
  mix: Mix;
  weights: Weights;
}

export interface Scenario {
  name: string;
  description: string;
  durationS: number;
  /** Reset ticket stock before starting. */
  resetTickets?: number;
  /** Stop early once every mode reports sold out. */
  stopOnSellout?: boolean;
  frame(t: number): Frame;
}

export const DEFAULT_MIX: Mix = { read: 0.8, join: 0.15, buy: 0.05 };
export const DEFAULT_WEIGHTS: Weights = { "us-east": 0.3, "us-west": 0.15, eu: 0.25, asia: 0.2, sa: 0.1 };

// "Follow the sun" keyframes: US evening -> EU -> Asia.
const SUN_US: Weights = { "us-east": 0.42, "us-west": 0.3, eu: 0.1, asia: 0.05, sa: 0.13 };
const SUN_EU: Weights = { "us-east": 0.15, "us-west": 0.07, eu: 0.6, asia: 0.13, sa: 0.05 };
const SUN_ASIA: Weights = { "us-east": 0.05, "us-west": 0.1, eu: 0.15, asia: 0.65, sa: 0.05 };

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};

export function lerpWeights(a: Weights, b: Weights, k: number): Weights {
  const out = {} as Weights;
  for (const r of REGIONS) out[r] = lerp(a[r], b[r], k);
  return out;
}

/** Piecewise follow-the-sun weights for phase p in [0,1]. */
export function sunWeights(p: number): Weights {
  // hold US, glide to EU, hold, glide to Asia, hold
  if (p < 0.15) return SUN_US;
  if (p < 0.4) return lerpWeights(SUN_US, SUN_EU, smooth((p - 0.15) / 0.25));
  if (p < 0.55) return SUN_EU;
  if (p < 0.8) return lerpWeights(SUN_EU, SUN_ASIA, smooth((p - 0.55) / 0.25));
  return SUN_ASIA;
}

export function makeScenarios(scale = 1): Record<string, Scenario> {
  const s = (x: number) => x * scale;
  return {
    live: {
      name: "live",
      description: "A crowd steered live by the dashboard (POST /control/drive)",
      durationS: 600,
      frame: () => ({ rate: s(320), mix: DEFAULT_MIX, weights: SUN_US }),
    },
    ramp: {
      name: "ramp",
      description: "Linear ramp from 200 to 4,000 ops/s over 50 s, then hold",
      durationS: 60,
      frame: (t) => ({ rate: s(lerp(200, 4000, clamp01(t / 50))), mix: DEFAULT_MIX, weights: DEFAULT_WEIGHTS }),
    },
    spike: {
      name: "spike",
      description: "400 ops/s, then a sudden 10x spike to 4,000 ops/s for 25 s, then back",
      durationS: 45,
      frame: (t) => ({ rate: s(t >= 10 && t < 35 ? 4000 : 400), mix: DEFAULT_MIX, weights: DEFAULT_WEIGHTS }),
    },
    shift: {
      name: "shift",
      description: "Steady 2,500 ops/s while the crowd follows the sun: US -> EU -> Asia",
      durationS: 60,
      frame: (t) => ({ rate: s(2500), mix: DEFAULT_MIX, weights: sunWeights(t / 60) }),
    },
    sellout: {
      name: "sellout",
      description: "Reset to 10,000 tickets; buy-heavy crowd at 4,000 ops/s until both sides sell out",
      durationS: 120,
      resetTickets: 10000,
      stopOnSellout: true,
      frame: (t) => ({
        rate: s(lerp(1000, 4000, clamp01(t / 5))),
        mix: { read: 0.5, join: 0.2, buy: 0.3 },
        weights: sunWeights(clamp01(t / 40) * 0.5),
      }),
    },
  };
}

// ---------------------------------------------------------------- metrics

/** Fixed-bucket latency histogram (log-ish) for cheap percentiles. */
class Hist {
  // bucket upper bounds in ms
  static bounds: number[] = (() => {
    const b: number[] = [];
    for (let v = 0.5; v < 20000; v *= 1.12) b.push(v);
    return b;
  })();
  counts = new Uint32Array(Hist.bounds.length + 1);
  n = 0;
  add(ms: number) {
    let lo = 0,
      hi = Hist.bounds.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (Hist.bounds[mid] < ms) lo = mid + 1;
      else hi = mid;
    }
    this.counts[lo]++;
    this.n++;
  }
  merge(o: Hist) {
    for (let i = 0; i < this.counts.length; i++) this.counts[i] += o.counts[i];
    this.n += o.n;
  }
  q(p: number): number {
    if (this.n === 0) return 0;
    const target = Math.ceil(p * this.n);
    let acc = 0;
    for (let i = 0; i < this.counts.length; i++) {
      acc += this.counts[i];
      if (acc >= target) return Hist.bounds[Math.min(i, Hist.bounds.length - 1)];
    }
    return Hist.bounds[Hist.bounds.length - 1];
  }
}

interface Bucket {
  t: number; // epoch ms of bucket start
  ok: number;
  err: number;
  soldOut: number;
  sent: number;
  reasons: Record<string, number>;
  hist: Hist; // answered requests only: an instant refusal is not a fast answer
}

const BUCKET_MS = 250;
const WINDOW_BUCKETS = 6; // 1.5 s rolling window

export interface ModeSnapshot {
  sentPerSec: number; // requests actually sent, measured
  okPerSec: number;
  errPerSec: number;
  soldOutPerSec: number;
  errorRate: number; // err / (ok+err)
  p50Ms: number;
  p99Ms: number;
  inflight: number;
  shed: number; // ops not sent because concurrency cap was hit (cumulative)
  /** Since the last start. Latencies cover answered requests. */
  totals: { ok: number; err: number; soldOut: number; bought: number; hostShed: number; p50Ms: number; p99Ms: number };
  /** Ticket ids handed to buyers, checked here independently of the server's audit. */
  receipts: { unique: number; duplicates: number };
  reasons: Record<string, number>; // rolling-window error reasons
  soldOut: boolean;
}

class ModeStats {
  buckets: Bucket[] = [];
  totals = { ok: 0, err: 0, soldOut: 0, bought: 0, hostShed: 0 };
  allHist = new Hist();
  tickets = new Set<number>();
  duplicateTickets = 0;
  inflight = 0;
  shed = 0;
  lastSoldOutAt = 0;
  lastBoughtAt = 0;

  private bucket(now: number): Bucket {
    const t = now - (now % BUCKET_MS);
    let b = this.buckets[this.buckets.length - 1];
    if (!b || b.t !== t) {
      b = { t, ok: 0, err: 0, soldOut: 0, sent: 0, reasons: {}, hist: new Hist() };
      this.buckets.push(b);
      if (this.buckets.length > 40) this.buckets.shift();
    }
    return b;
  }
  sent() {
    this.bucket(Date.now()).sent++;
  }
  receipt(ticketId: unknown) {
    if (typeof ticketId !== "number") return;
    if (this.tickets.has(ticketId)) this.duplicateTickets++;
    this.tickets.add(ticketId);
  }
  record(ok: boolean, ms: number, reason?: string) {
    const now = Date.now();
    const b = this.bucket(now);
    if (ok) {
      b.ok++;
      this.totals.ok++;
    } else if (reason === "sold_out") {
      // sold_out is a correct answer, not a failure
      b.ok++;
      b.soldOut++;
      this.totals.ok++;
      this.totals.soldOut++;
      this.lastSoldOutAt = now;
    } else {
      b.err++;
      this.totals.err++;
      if (reason === "host_shed" || reason === "client_shed" || reason === "timeout" || reason === "network") this.totals.hostShed++;
      const r = reason ?? "error";
      b.reasons[r] = (b.reasons[r] ?? 0) + 1;
    }
    if (ok || reason === "sold_out") {
      b.hist.add(ms);
      this.allHist.add(ms);
    }
  }
  snapshot(): ModeSnapshot {
    const now = Date.now();
    const cur = now - (now % BUCKET_MS);
    // use the last WINDOW_BUCKETS *complete* buckets
    const win = this.buckets.filter((b) => b.t < cur && b.t >= cur - WINDOW_BUCKETS * BUCKET_MS);
    const secs = (WINDOW_BUCKETS * BUCKET_MS) / 1000;
    const h = new Hist();
    let sent = 0,
      ok = 0,
      err = 0,
      so = 0;
    const reasons: Record<string, number> = {};
    for (const b of win) {
      sent += b.sent;
      ok += b.ok;
      err += b.err;
      so += b.soldOut;
      h.merge(b.hist);
      for (const [k, v] of Object.entries(b.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
    }
    return {
      sentPerSec: sent / secs,
      okPerSec: ok / secs,
      errPerSec: err / secs,
      soldOutPerSec: so / secs,
      errorRate: ok + err ? err / (ok + err) : 0,
      p50Ms: h.q(0.5),
      p99Ms: h.q(0.99),
      inflight: this.inflight,
      shed: this.shed,
      totals: { ...this.totals, p50Ms: this.allHist.q(0.5), p99Ms: this.allHist.q(0.99) },
      receipts: { unique: this.tickets.size, duplicates: this.duplicateTickets },
      reasons,
      soldOut: this.lastSoldOutAt > 0 && this.lastSoldOutAt >= this.lastBoughtAt,
    };
  }
}

// ---------------------------------------------------------------- runner

/** Live changes to the crowd, applied on top of the running scenario. */
export interface Drive {
  rate?: number;
  mix?: Mix;
  weights?: Weights;
  /** Seconds to glide from the current crowd to the new one. */
  easeS?: number;
}

export interface RunnerOptions {
  baseUrl: string; // e.g. http://localhost:8787
  modes: Mode[];
  maxInflight?: number; // per mode
  timeoutMs?: number;
  tickMs?: number;
  onLog?: (msg: string) => void;
}

export interface RunnerStatus {
  running: boolean;
  scenario: string | null;
  description: string | null;
  elapsedS: number;
  durationS: number;
  frame: Frame | null;
  modes: Partial<Record<Mode, ModeSnapshot>>;
  startedAt: number | null;
  finishedReason: string | null;
}

function pickWeighted<K extends string>(w: Record<K, number>, keys: readonly K[]): K {
  let sum = 0;
  for (const k of keys) sum += w[k];
  let x = Math.random() * sum;
  for (const k of keys) {
    x -= w[k];
    if (x <= 0) return k;
  }
  return keys[keys.length - 1];
}

const OPS: readonly OpKind[] = ["read", "join", "buy"];

export class LoadRunner {
  opts: Required<Omit<RunnerOptions, "onLog">> & { onLog?: (m: string) => void };
  stats = new Map<Mode, ModeStats>();
  scenario: Scenario | null = null;
  startedAt: number | null = null;
  finishedReason: string | null = null;
  stoppedAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pool: HttpPool | null = null;
  private carry = 0;
  private seq = 0;
  private lastFrame: Frame | null = null;
  private driven: { from: Frame; to: Drive; at: number } | null = null;
  private lastTick = 0;
  private soldOutSince = 0;

  constructor(opts: RunnerOptions) {
    this.opts = { maxInflight: 4096, timeoutMs: 3000, tickMs: 20, ...opts };
    for (const m of opts.modes) this.stats.set(m, new ModeStats());
    if (opts.baseUrl.startsWith("http://")) this.pool = new HttpPool(opts.baseUrl, this.opts.maxInflight * opts.modes.length);
  }

  get running() {
    return this.timer !== null;
  }

  async reset(tickets = 10000) {
    await Promise.all(
      this.opts.modes.map((m) =>
        fetch(`${this.opts.baseUrl}/api/${m}/reset`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tickets }),
        }).then((r) => r.text()),
      ),
    );
  }

  /** Steer the crowd. Fields left out keep their last driven value, or the scenario's own. */
  drive(d: Drive) {
    if (!this.running || !this.lastFrame) return false;
    this.driven = { from: this.lastFrame, to: { ...this.driven?.to, ...d }, at: performance.now() };
    return true;
  }

  private frameAt(t: number): Frame {
    const f = this.scenario!.frame(t);
    if (!this.driven) return f;
    const { from, to, at } = this.driven;
    const k = to.easeS ? smooth((performance.now() - at) / 1000 / to.easeS) : 1;
    const mix = to.mix ?? f.mix;
    return {
      rate: lerp(from.rate, to.rate ?? f.rate, k),
      weights: lerpWeights(from.weights, to.weights ?? f.weights, k),
      mix: { read: lerp(from.mix.read, mix.read, k), join: lerp(from.mix.join, mix.join, k), buy: lerp(from.mix.buy, mix.buy, k) },
    };
  }

  async start(sc: Scenario, initial?: Drive) {
    this.stop("replaced");
    for (const m of this.opts.modes) this.stats.set(m, new ModeStats());
    if (sc.resetTickets) await this.reset(sc.resetTickets);
    this.scenario = sc;
    this.startedAt = Date.now();
    this.finishedReason = null;
    this.stoppedAt = null;
    this.lastFrame = sc.frame(0);
    this.driven = initial ? { from: this.lastFrame, to: { ...initial, easeS: 0 }, at: 0 } : null;
    this.carry = 0;
    this.soldOutSince = 0;
    this.lastTick = performance.now();
    this.timer = setInterval(() => this.tick(), this.opts.tickMs);
    this.opts.onLog?.(`started ${sc.name}: ${sc.description}`);
  }

  stop(reason = "stopped") {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.finishedReason = reason;
      this.stoppedAt = Date.now();
      this.opts.onLog?.(`${this.scenario?.name ?? "scenario"} ${reason}`);
    }
  }

  private tick() {
    const sc = this.scenario!;
    const now = performance.now();
    const dt = (now - this.lastTick) / 1000;
    this.lastTick = now;
    const t = (Date.now() - this.startedAt!) / 1000;
    if (t >= sc.durationS) return this.stop("finished");
    if (sc.stopOnSellout) {
      const all = this.opts.modes.every((m) => this.stats.get(m)!.snapshot().soldOut);
      if (all) {
        if (!this.soldOutSince) this.soldOutSince = Date.now();
        else if (Date.now() - this.soldOutSince > 2000) return this.stop("sold out");
      } else this.soldOutSince = 0;
    }
    const f = this.frameAt(t);
    this.lastFrame = f;
    this.carry += f.rate * Math.min(dt, 0.2);
    let n = Math.floor(this.carry);
    this.carry -= n;
    while (n-- > 0) {
      const op = pickWeighted(f.mix as unknown as Record<OpKind, number>, OPS);
      const region = pickWeighted(f.weights, REGIONS);
      const userId = `u-${region}-${(this.seq++).toString(36)}`;
      for (const m of this.opts.modes) this.send(m, op, region, userId);
    }
  }

  private send(mode: Mode, op: OpKind, region: Region, userId: string) {
    const st = this.stats.get(mode)!;
    if (st.inflight >= this.opts.maxInflight) {
      st.shed++;
      st.sent();
      st.record(false, this.opts.timeoutMs, "client_shed");
      return;
    }
    st.inflight++;
    st.sent();
    const path = `/api/${mode}`;
    const t0 = performance.now();
    const req =
      op === "read"
        ? this.http("GET", `${path}/stock?region=${region}`)
        : this.http("POST", `${path}/${op}`, JSON.stringify({ region, userId }));
    req
      .then((r) => {
        const ms = performance.now() - t0;
        let body: any = null;
        try {
          body = JSON.parse(r.body);
        } catch {}
        const httpOk = r.status >= 200 && r.status < 300;
        if (!httpOk && !body) return st.record(false, ms, `http_${r.status}`);
        // The Worker sheds when this laptop is the bottleneck. Never count that as the object refusing.
        const why = body?.detail === "host saturated" ? "host_shed" : (body?.reason ?? `http_${r.status}`);
        if (op === "read") return st.record(httpOk && typeof body?.remaining === "number", ms, why);
        if (body?.ok) {
          if (op === "buy") {
            st.totals.bought++;
            st.lastBoughtAt = Date.now();
            st.receipt(body.ticketId);
          }
          return st.record(true, ms);
        }
        st.record(false, ms, why);
      })
      .catch((e) => {
        const ms = performance.now() - t0;
        st.record(false, ms, e?.name === "TimeoutError" ? "timeout" : "network");
      })
      .finally(() => st.inflight--);
  }

  /** Keep-alive pooled request for http:// backends; fetch for https://. */
  private http(method: string, path: string, body?: string): Promise<PoolResponse> {
    if (this.pool) return this.pool.request(method, path, body, this.opts.timeoutMs);
    return fetch(this.opts.baseUrl + path, {
      method,
      body,
      headers: body ? { "content-type": "application/json" } : undefined,
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    }).then(async (r) => ({ status: r.status, body: await r.text() }));
  }

  status(): RunnerStatus {
    const modes: RunnerStatus["modes"] = {};
    for (const [m, s] of this.stats) modes[m] = s.snapshot();
    const sc = this.scenario;
    return {
      running: this.running,
      scenario: sc?.name ?? null,
      description: sc?.description ?? null,
      elapsedS: this.startedAt ? Math.min(((this.stoppedAt ?? Date.now()) - this.startedAt) / 1000, sc?.durationS ?? 0) : 0,
      durationS: sc?.durationS ?? 0,
      frame: this.running ? this.lastFrame : null,
      modes,
      startedAt: this.startedAt,
      finishedReason: this.finishedReason,
    };
  }
}
