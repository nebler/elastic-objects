/**
 * Escrow tokens as integer ranges [lo, hi).
 *
 * The leader holds the unallocated pool; each copy holds a share. Ranges are
 * disjoint by construction, so no token can ever be spent twice and the total
 * spent can never exceed the total minted. That is the whole "never oversell"
 * argument; the rest is about moving shares to where the demand is.
 */
import { ElasticError } from "./errors.js";

export type Range = [lo: number, hi: number];

/** Most units one op may take: they are passed to its handler one by one. */
export const MAX_TAKE = 1_000_000;

/**
 * Every number that enters escrow passes here. A negative mint would reissue
 * live serials; a NaN would poison every rate and borrow size computed from it.
 */
export function quantity(n: unknown, what: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max) return n;
  const shown = typeof n === "number" || n === undefined || n === null ? String(n) : typeof n;
  throw new ElasticError("bad_argument", `${what} must be a whole number from ${min} to ${max}, got ${shown}`);
}

export const size = (rs: Range[]) => rs.reduce((s, [lo, hi]) => s + hi - lo, 0);

export class Tokens {
  ranges: Range[] = [];

  constructor(ranges: Range[] = []) {
    for (const r of ranges) this.add(r);
  }

  get count(): number {
    let n = 0;
    for (const [lo, hi] of this.ranges) n += hi - lo;
    return n;
  }

  /** Adjacent ranges are merged: the list is written to storage whenever it changes, so keep it short. */
  add([lo, hi]: Range): void {
    if (hi <= lo) return;
    const last = this.ranges[this.ranges.length - 1];
    if (last && last[1] === lo) last[1] = hi;
    else if (last && last[0] === hi) last[0] = lo;
    else this.ranges.push([lo, hi]);
    if (this.ranges.length > this.compactAt) this.compact();
  }

  private compactAt = 64;

  private compact(): void {
    const sorted = this.ranges.sort((a, b) => a[0] - b[0]);
    this.ranges = [];
    for (const r of sorted) {
      const last = this.ranges[this.ranges.length - 1];
      if (last && last[1] === r[0]) last[1] = r[1];
      else this.ranges.push(r);
    }
    this.compactAt = Math.max(64, 2 * this.ranges.length);
  }

  addAll(rs: Range[]): void {
    for (const r of rs) this.add(r);
  }

  /** The tokens `take(n)` would return, without taking them. */
  peek(n: number): number[] {
    const out: number[] = [];
    for (const [lo, hi] of this.ranges) for (let t = lo; t < hi && out.length < n; t++) out.push(t);
    return out;
  }

  /** Take `n` individual tokens (fewer if not enough). */
  take(n: number): number[] {
    const out: number[] = [];
    while (out.length < n && this.ranges.length) {
      const r = this.ranges[0]!;
      out.push(r[0]++);
      if (r[0] >= r[1]) this.ranges.shift();
    }
    return out;
  }

  /** Split off up to `n` tokens as ranges (for granting or returning a share). */
  split(n: number): Range[] {
    const out: Range[] = [];
    while (n > 0 && this.ranges.length) {
      const r = this.ranges[this.ranges.length - 1]!;
      const k = Math.min(n, r[1] - r[0]);
      out.push([r[1] - k, r[1]]);
      r[1] -= k;
      n -= k;
      if (r[1] <= r[0]) this.ranges.pop();
    }
    return out;
  }
}
