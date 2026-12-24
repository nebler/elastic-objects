/**
 * Escrow tokens as integer ranges [lo, hi).
 *
 * An object has one pool per quantity, named after the field, and every pool
 * has its own serials and its own books. The leader holds the unallocated
 * tokens; each copy holds a share. Ranges are
 * disjoint by construction, so no token can ever be spent twice and the total
 * spent can never exceed the total minted. That is the whole "never oversell"
 * argument; the rest is about moving shares to where the demand is.
 */
import { ElasticError } from "./errors.js";

export type Range = [lo: number, hi: number];

/** Most units one op may take. */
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

export const size = (rs: Range[]) => rs.reduce((s, [lo, hi]) => s + (hi - lo), 0);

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

  /** The tokens that `take(n)` would remove, after the first `skip`. The caller has checked that there are enough. */
  peek(n: number, skip = 0): Range[] {
    const out: Range[] = [];
    for (let [lo, hi] of this.ranges) {
      const past = Math.min(skip, hi - lo);
      skip -= past;
      lo += past;
      const k = Math.min(n, hi - lo);
      if (k > 0) out.push([lo, lo + k]);
      n -= k;
      if (n <= 0) break;
    }
    return out;
  }

  /** Take `n` tokens (fewer if not enough). */
  take(n: number): Range[] {
    const out: Range[] = [];
    while (n > 0 && this.ranges.length) {
      const r = this.ranges[0]!;
      const k = Math.min(n, r[1] - r[0]);
      out.push([r[0], r[0] + k]);
      r[0] += k;
      n -= k;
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

/** Token ranges, or amounts, by pool. */
export type Bundle = Record<string, Range[]>;
export type Amounts = Record<string, number>;

export const bundleSize = (b: Bundle) => Object.values(b).reduce((s, rs) => s + size(rs), 0);

/** Thrown (and caught by the runtime) to end a run that needs tokens this node does not have yet. */
const SHORT = new Error("elastic: this method is waiting for units and will run again; do not catch this");

/** Why a run stopped: `need` units of `pool` must be here first, or this copy must renew its lease. */
export interface Short {
  pool: string;
  need: number;
  lease?: true;
}

/** What a node lets one run of a method see of its tokens. */
export interface Purse {
  count(pool: string): number;
  peek(pool: string, n: number, skip: number): Range[];
  /** How many units may still be put. */
  room(pool: string): number;
  /** False: this copy may not sell now. */
  leased(): boolean;
}

/**
 * The till a method takes from and puts into while it runs. Nothing moves until
 * the run commits. If a `take` finds too little, the run is thrown away, the
 * node fetches more, and the method runs again from the start. `none` lists
 * what the whole object is known not to have: such a take gets null.
 */
export class Till {
  readonly taken = new Map<string, number>();
  readonly puts = new Map<string, number>();
  short: Short | null = null;
  private open = true;

  constructor(
    private purse: Purse,
    private none: { get(pool: string): number | undefined } = new Map(),
  ) {}

  take(pool: string, n: number, what = `${pool}.take()`): Range[] | null {
    this.check(what);
    quantity(n, what, 1, MAX_TAKE);
    const had = this.taken.get(pool) ?? 0;
    const need = had + n;
    if (this.purse.count(pool) < need) {
      if (need >= (this.none.get(pool) ?? Infinity)) return null;
      this.short = { pool, need };
      throw SHORT;
    }
    if (!this.purse.leased()) {
      this.short = { pool, need, lease: true };
      throw SHORT;
    }
    this.taken.set(pool, need);
    return this.purse.peek(pool, n, had);
  }

  put(pool: string, n: number, what = `${pool}.put()`): void {
    this.check(what);
    const had = this.puts.get(pool) ?? 0;
    this.puts.set(pool, quantity(had + quantity(n, what, 0), what, 0, this.purse.room(pool)));
  }

  close(): void {
    this.open = false;
  }

  private check(what: string) {
    if (!this.open) throw new Error(`${what} was called after the method returned`);
    if (this.short) throw SHORT; // the method caught it: this run is over all the same
  }
}
