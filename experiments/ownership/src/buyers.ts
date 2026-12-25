/** Buyers, and a judge who sees every decision at its true time. The same buyers, with the same seed, come to every system. */
import { type Rand, seeded } from "../../../runtime/src/core/clock.js";
import type { Ev } from "./slots.js";
import type { Result, System } from "./systems.js";
import { type Venue, sectionOf, sections } from "./venue.js";
import type { World } from "./world.js";

export interface Load {
  regions: string[];
  /** Share of the buyers in each region. */
  weights: number[];
  perSec: number;
  buyers: number;
  seed: number;
  holdMs: number;
  /** Time in checkout, uniform. */
  think: [number, number];
  /** Zipf exponent of the demand for sections. */
  zipf: number;
  /** Chance that a buyer wants what is popular in their region, and not what is popular everywhere. */
  affinity: number;
  /** Shares of the buyers who want: a named place on the map; anywhere at all; else the best in a section. */
  named: number;
  anywhere: number;
  /** Chance of a group of 1, 2, 3, 4. */
  groups: number[];
  /** "wave": the regions come one after the other instead of together. */
  shape: "steady" | "wave";
  payRate: number;
}

export const LOAD: Load = {
  regions: ["us-east", "eu", "us-west", "asia", "sa"],
  weights: [0.35, 0.3, 0.15, 0.15, 0.05],
  perSec: 1000,
  buyers: 15_000,
  seed: 1,
  holdMs: 8000,
  think: [1000, 6000],
  zipf: 1,
  affinity: 0,
  named: 0.3,
  anywhere: 0.1,
  groups: [0.35, 0.4, 0.1, 0.15],
  shape: "steady",
  payRate: 0.8,
};

export interface Ask {
  /** What was wanted: a section (best), a place on the map (named), or anything. */
  what: "best" | "named" | "any" | "pay";
  region: string;
  section: number | null;
  n: number;
  t0: number;
  t1: number;
  kind: string;
  code?: string;
  /** Said "none left", and at every moment between question and answer there was some. */
  wrong?: boolean;
  /** First question of its buyer. */
  first: boolean;
}

export interface Tally {
  asks: Ask[];
  buyers: { region: string; served: boolean; paid: boolean; row: number; asks: number }[];
  /** When seats were sold for good, in order. */
  soldAt: number[];
  zero: number;
}

const choose = (r: number, w: number[]) => {
  let i = 0;
  for (r *= w.reduce((a, b) => a + b, 0); i < w.length - 1 && r >= w[i]!; i++) r -= w[i]!;
  return i;
};

/** The state of every seat, known only to the judge (and, a second late, to the maps that buyers look at). */
export class Truth {
  readonly events = new Map<number, Ev[]>();
  private queue: [T: number, seat: number, until: number][] = [];
  private head = 0;
  private shown: Float64Array;
  readonly soldAt: number[] = [];

  constructor(readonly v: Venue, private readonly lagMs = 1000) {
    this.shown = new Float64Array(v.seats);
  }
  note = (seat: number, e: Ev) => {
    let list = this.events.get(seat);
    if (!list) this.events.set(seat, (list = []));
    list.push(e);
    if (e.kind === "pay") this.soldAt.push(e.T);
    if (e.kind !== "expire") this.queue.push([e.T, seat, e.kind === "hold" ? e.until : e.kind === "pay" ? Infinity : 0]);
  };
  /** What a map from a cache shows now. */
  looksFree(seat: number, now: number): boolean {
    for (; this.head < this.queue.length && this.queue[this.head]![0] <= now - this.lagMs; this.head++) this.shown[this.queue[this.head]![1]] = this.queue[this.head]![2];
    return this.shown[seat]! <= now - this.lagMs;
  }

  /** For each section, over time: in how many rows are there still n free neighbours? */
  private steps(section: number): { t: number[]; c: number[][] } {
    const { v } = this;
    const changes: [t: number, seat: number, taken: boolean][] = [];
    for (let i = section * v.perSection; i < (section + 1) * v.perSection; i++) {
      const list = this.events.get(i) ?? [];
      list.forEach((e, k) => {
        if (e.kind !== "hold") return;
        changes.push([e.T, i, true]);
        const next = list[k + 1];
        if (next?.kind === "pay") return;
        changes.push([next?.kind === "cancel" ? next.T : e.until, i, false]);
      });
    }
    // At one moment, an end comes before a new hold of the same seat.
    changes.sort((a, b) => a[0] - b[0] || Number(a[2]) - Number(b[2]));
    const taken = new Uint8Array(v.perSection);
    const runs = new Array<number>(v.perSection / v.perRow).fill(v.perRow);
    const now = [0, 1, 2, 3, 4].map(() => runs.length);
    const t = [-Infinity];
    const c = [[...now]];
    for (const [at, seat, on] of changes) {
      const i = seat - section * v.perSection;
      taken[i] = on ? 1 : 0;
      const row = Math.floor(i / v.perRow);
      let [run, best] = [0, 0];
      for (let k = row * v.perRow; k < (row + 1) * v.perRow; k++) best = Math.max(best, (run = taken[k] ? 0 : run + 1));
      for (let n = 1; n <= 4; n++) now[n]! += Number(best >= n) - Number(runs[row]! >= n);
      runs[row] = best;
      if (t[t.length - 1] === at) c[c.length - 1] = [...now];
      else t.push(at), c.push([...now]);
    }
    return { t, c };
  }

  /** Mark the answers "none left" that were wrong at every moment between question and answer. */
  judge(asks: Ask[]): void {
    const all = Array.from({ length: sections(this.v) }, (_, s) => this.steps(s));
    const least = (s: number, n: number, t0: number, t1: number) => {
      const { t, c } = all[s]!;
      let [lo, hi] = [0, t.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (t[mid]! <= t0) lo = mid + 1;
        else hi = mid;
      }
      let min = c[lo - 1]![n]!;
      for (; lo < t.length && t[lo]! <= t1; lo++) min = Math.min(min, c[lo]![n]!);
      return min;
    };
    for (const a of asks) {
      if (a.kind !== "none") continue;
      a.wrong = a.section === null ? all.some((_, s) => least(s, a.n, a.t0, a.t1) > 0) : least(a.section, a.n, a.t0, a.t1) > 0;
    }
  }
}

/** A buyer who hears "none left" tries another section twice, then anywhere, then leaves. */
export async function run(w: World, sys: System, truth: Truth, l: Load): Promise<Tally> {
  const { v } = truth;
  const { clock } = w;
  const S = sections(v);
  const zero = clock.t;
  const out: Tally = { asks: [], buyers: [], soldAt: truth.soldAt, zero };
  const law = Array.from({ length: S }, (_, i) => 1 / (i + 1) ** l.zipf);
  /** What is popular in a region: the same law, on another order of the sections. */
  const local = l.regions.map((_, r) => {
    const x = seeded(1000 + r);
    return Array.from({ length: S }, (_, i) => i).map((i) => [x(), i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  });
  let open = l.buyers;

  const buyer = async (k: number, region: number, x: Rand) => {
    const from = l.regions[region]!;
    const like = () => {
      const i = choose(x(), law);
      return x() < l.affinity ? local[region]![i]! : i;
    };
    const n = 1 + choose(x(), l.groups);
    const kind = x();
    let what: Ask["what"] = kind < l.named ? "named" : kind < l.named + l.anywhere ? "any" : "best";
    let section: number | null = what === "any" ? null : like();
    const me = { region: from, served: false, paid: false, row: 0, asks: 0 };
    out.buyers.push(me);
    const ask = async (what: Ask["what"], section: number | null, f: () => Promise<Result>) => {
      const a: Ask = { what, region: from, section, n, t0: clock.t, t1: 0, kind: "", first: me.asks++ === 0 };
      const r = await f();
      a.t1 = clock.t;
      a.kind = r.kind;
      if (r.kind === "failed") a.code = r.code;
      out.asks.push(a);
      return r;
    };
    let got: Extract<Result, { kind: "ok" }> | null = null;
    let h = "";
    let [nones, fails, taken] = [0, 0, 0];
    for (let i = 0; !got && i < 20; i++) {
      h = `${k}.${i}`;
      let r: Result;
      const seats = what === "named" ? map(truth, section!, n, x, clock.t) : null;
      if (what === "named" && !seats) what = "best"; // the map shows no such place
      if (seats) r = await ask("named", section, () => sys.holdSeats(from, h, seats));
      else r = await ask(what, section, () => sys.hold(from, h, section, n));
      if (r.kind === "ok") got = r;
      else if (r.kind === "taken") {
        if (++taken >= 3) what = "best";
      } else if (r.kind === "failed") {
        if (++fails > 5) break;
        await clock.sleep(500 + x() * 1000);
      } else if (++nones === 3) [what, section] = ["any", null];
      else if (nones > 3) break;
      else section = like();
    }
    if (!got) return;
    const { seats, at } = got;
    me.served = true;
    me.row = Math.floor((seats[0]! % v.perSection) / v.perRow);
    const end = x();
    if (end >= l.payRate + (1 - l.payRate) / 2) return; // leaves the hold behind
    await clock.sleep(l.think[0] + x() * (l.think[1] - l.think[0]));
    for (let i = 0; i < 5; i++) {
      const r = await ask("pay", sectionOf(v, seats[0]!), () => (end < l.payRate ? sys.pay(from, h, seats, at) : sys.cancel(from, h, seats, at)));
      if (r.kind === "ok") me.paid = end < l.payRate;
      if (r.kind !== "failed") return;
      await clock.sleep(200 + x() * 300);
    }
  };

  const x = seeded(l.seed * 7919);
  const total = (l.buyers / l.perSec) * 1000;
  let t = 0;
  for (let k = 0; k < l.buyers; k++) {
    t += (-Math.log(1 - x()) * 1000) / l.perSec;
    let region = choose(x(), l.weights);
    if (l.shape === "wave") {
      // Most of the buyers of the moment are in one region, and that region changes.
      const turn = Math.min(l.regions.length - 1, Math.floor((t / total) * l.regions.length));
      if (x() < 0.8) region = turn;
    }
    const own = seeded(l.seed * 1e6 + k);
    clock.after(t, () => void buyer(k, region, own).finally(() => open--));
  }
  while (open > 0) {
    await clock.runUntil(clock.t + 200);
    if (clock.t - zero > total + 300_000) throw new Error(`${open} buyers never finished`);
  }
  return out;
}

/** Pick `n` neighbours that the map shows as free, or null. */
function map(truth: Truth, section: number, n: number, x: Rand, now: number): number[] | null {
  const { v } = truth;
  const rows = v.perSection / v.perRow;
  const start = Math.floor(x() * rows);
  for (let k = 0; k < rows; k++) {
    const lo = section * v.perSection + ((start + k) % rows) * v.perRow;
    const places: number[] = [];
    for (let i = lo, run = 0; i < lo + v.perRow; i++) {
      run = truth.looksFree(i, now) ? run + 1 : 0;
      if (run >= n) places.push(i - n + 1);
    }
    if (places.length) {
      const at = places[Math.floor(x() * places.length)]!;
      return Array.from({ length: n }, (_, i) => at + i);
    }
  }
  return null;
}
