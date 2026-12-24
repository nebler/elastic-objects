/** The event log the dashboard shows, and small helpers for rates. */
export type EventKind = "spawn" | "retire" | "leader_move" | "borrow" | "reclaim" | "reset" | "sync" | "recover" | "warn";

export interface ElasticEvent {
  t: number;
  kind: EventKind;
  region: string;
  detail: string;
}

export class EventLog {
  private items: ElasticEvent[] = [];
  constructor(private max = 200) {}

  push(e: ElasticEvent): void {
    this.items.push(e);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
  }

  recent(n = 50): ElasticEvent[] {
    return this.items.slice(-n);
  }

  all(): ElasticEvent[] {
    return this.items.slice();
  }

  load(items: ElasticEvent[]): void {
    this.items = items.slice(-this.max);
  }
}

/** Per-key counters that are drained into exponentially smoothed rates. */
export class RateMeter {
  // Keys can be user input: no inherited names.
  private counts: Record<string, number> = Object.create(null);
  rates: Record<string, number> = Object.create(null);

  add(key: string, n = 1): void {
    if (!Number.isFinite(n) || n < 0) return; // one NaN would stick in the average for good
    this.counts[key] = (this.counts[key] ?? 0) + n;
  }

  /** Merge counts reported by someone else. */
  addAll(counts: Record<string, number>): void {
    for (const [k, n] of Object.entries(counts)) this.add(k, n);
  }

  /** Drain counts and return them (for reporting upstream). */
  drain(): Record<string, number> {
    const c = { ...this.counts }; // RPC refuses objects without a prototype
    this.counts = Object.create(null);
    return c;
  }

  /** The rates as a plain object, to send away. */
  snapshot(): Record<string, number> {
    return { ...this.rates };
  }

  load(rates: Record<string, number>): void {
    this.rates = Object.assign(Object.create(null), rates);
  }

  /** Fold the counts of the last `elapsedMs` into smoothed per-second rates. */
  tick(elapsedMs: number, alpha = 0.5): Record<string, number> {
    const c = this.drain();
    const keys = new Set([...Object.keys(c), ...Object.keys(this.rates)]);
    for (const k of keys) {
      const inst = ((c[k] ?? 0) * 1000) / Math.max(1, elapsedMs);
      const r = alpha * inst + (1 - alpha) * (this.rates[k] ?? 0);
      if (r < 0.01) delete this.rates[k];
      else this.rates[k] = r;
    }
    return this.rates;
  }
}

/** Sliding window of latency samples and counters per class and method, for stats endpoints. */
export class Window {
  private samples: { t: number; ms: number; cls: string; ok: boolean; op: string }[] = [];
  constructor(private spanMs = 5000) {}

  record(t: number, cls: string, ms: number, ok: boolean, op = cls): void {
    this.samples.push({ t, ms, cls, ok, op });
    // Nobody may ever ask for a summary, so trim here too.
    if (this.samples.length % 1024 === 0) this.trim(t);
  }

  private trim(now: number): void {
    const from = now - this.spanMs;
    let i = Math.max(0, this.samples.length - 100_000);
    while (i < this.samples.length && this.samples[i]!.t < from) i++;
    if (i > 0) this.samples.splice(0, i);
  }

  summary(now: number) {
    this.trim(now);
    const secs = this.spanMs / 1000;
    const perSec: Record<string, number> = {};
    const perMethod: Record<string, number> = {};
    let errors = 0;
    const lat: number[] = [];
    for (const s of this.samples) {
      if (s.ok) {
        perSec[s.cls] = (perSec[s.cls] ?? 0) + 1 / secs;
        perMethod[s.op] = (perMethod[s.op] ?? 0) + 1 / secs;
        lat.push(s.ms);
      } else errors += 1 / secs;
    }
    lat.sort((a, b) => a - b);
    const pct = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]! : 0);
    return { perSec, perMethod, errorsPerSec: errors, p50Ms: pct(0.5), p99Ms: pct(0.99) };
  }
}
