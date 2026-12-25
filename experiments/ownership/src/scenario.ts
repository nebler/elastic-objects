/** One system under one load, and what came of it. */
import { type SlotsOptions, slots } from "./slots.js";
import { LOAD, type Load, Truth, run } from "./buyers.js";
import { Fixed, type FixedObject, Owned, type OwnedOptions, type System } from "./systems.js";
import { VENUE, type Venue, blocks, blocksIn, sections } from "./venue.js";
import { RTT, World } from "./world.js";

export type SystemName =
  /** one object, every call exclusive */
  | "A"
  /** one object per section: all in the home region, or each where most of its buyers are */
  | "B" | "B-placed"
  /** one object per region, with fixed rows of every section: as many as the region has buyers, or all the same */
  | "S" | "S-equal"
  /** ownership, with the runtime's borrow settings; O5 asks for five times as much at once; O4 has four copies per region */
  | "O" | "O5" | "O4";

/** Cloudflare list prices, as in experiments/allowance-bench/src/drive.ts. */
const PRICE = { request: 0.15 / 1e6, row: 1 / 1e6, gbs: 12.5 / 1e6, gb: 0.128 };

export const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
const r1 = (x: number) => Math.round(x * 10) / 10;

function objects(name: SystemName, v: Venue, l: Load): FixedObject[] {
  const home = l.regions[0]!;
  if (name === "A") return [{ id: "", region: home, blocks: new Set(blocksIn(v, null)) }];
  if (name.startsWith("B")) {
    const S = sections(v);
    const law = Array.from({ length: S }, (_, i) => 1 / (i + 1) ** l.zipf);
    return Array.from({ length: S }, (_, s) => {
      let at = home;
      if (name === "B-placed") at = placed(l, s, law);
      return { id: `s${s}`, region: at, blocks: new Set(blocksIn(v, s)) };
    });
  }
  // S: rows dealt out like cards, so each region has front rows and back rows of every section.
  const w = name === "S" ? l.weights : l.weights.map(() => 1);
  const sum = w.reduce((a, b) => a + b, 0);
  const credit = w.map(() => 0);
  const has = l.regions.map(() => new Set<number>());
  const perRow = v.perRow / v.perBlock;
  for (let row = 0; row < blocks(v) / perRow; row++) {
    w.forEach((x, i) => (credit[i]! += x / sum));
    const i = credit.indexOf(Math.max(...credit));
    credit[i]!--;
    for (let k = 0; k < perRow; k++) has[i]!.add(row * perRow + k);
  }
  return l.regions.map((region, i) => ({ id: `r-${region}`, region, blocks: has[i]! }));
}

import { seeded } from "../../../runtime/src/core/clock.js";
/** Where the buyers of section `s` wait least in total: placement by somebody who knows the demand. */
function placed(l: Load, s: number, law: number[]): string {
  const demand = l.regions.map((_, r) => {
    const x = seeded(1000 + r);
    const order = law.map((_, i) => i).map((i) => [x(), i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
    return l.weights[r]! * ((1 - l.affinity) * law[s]! + l.affinity * law[order.indexOf(s)]!);
  });
  const rtt = (a: string, b: string) => (a === b ? 2 : (RTT[`${a}|${b}`] ?? RTT[`${b}|${a}`] ?? 150));
  const cost = (at: string) => l.regions.reduce((sum, r, i) => sum + demand[i]! * rtt(r, at), 0);
  return l.regions.reduce((best, r) => (cost(r) < cost(best) ? r : best));
}

export interface Row {
  system: string;
  seed: number;
  /** ms, for a hold: all questions; the first best-available question; a named place. */
  p50: number;
  p99: number;
  /** Holds that were granted: best available, and "none left". */
  okP50: number;
  okP99: number;
  noP50: number;
  noP99: number;
  bestP50: number;
  bestP99: number;
  namedP50: number;
  namedP99: number;
  payP50: number;
  payP99: number;
  /** Seats sold per second between 10% and 90% of the sales. */
  soldPerSec: number;
  /** Seconds until so much of the venue was sold (0: it was not). */
  sold90: number;
  sold99: number;
  sold: number;
  served: number;
  none: number;
  wrongNone: number;
  /** Of those, asked about the whole venue. */
  wrongAny: number;
  taken: number;
  overloaded: number;
  busy: number;
  unreachable: number;
  /** Said "none left" about a section, although somebody who asked later got as many seats there. */
  overtaken: number;
  /** Of the holds asked while a region was cut off, how many percent failed: for buyers in it, and elsewhere. */
  cutIn: number;
  cutOut: number;
  servedBy: Record<string, number>;
  rowBy: Record<string, number>;
  p50By: Record<string, number>;
  moves: number;
  asksForBlocks: number;
  messages: number;
  rows: number;
  nodes: number;
  seconds: number;
  /** Modelled, per 1,000 seats sold. */
  usd: number;
}

export interface Scenario {
  system: SystemName;
  load?: Partial<Load>;
  venue?: Partial<Venue>;
  owned?: Partial<OwnedOptions>;
  /** Cut this region off, from when to when (ms). */
  cut?: { region: string; from: number; to: number };
}

export async function scenario(sc: Scenario): Promise<Row> {
  const v: Venue = { ...VENUE, ...sc.venue };
  const l: Load = { ...LOAD, ...sc.load };
  const truth = new Truth(v);
  const owned = sc.system.startsWith("O");
  let w: World | null = null;
  const list = owned ? [] : objects(sc.system, v, l);
  const opts: SlotsOptions = {
    venue: v,
    cls: owned ? "owner" : "exclusive",
    trueNow: () => w?.clock.t ?? 0,
    onEvent: truth.note,
    onConflict: (what) => {
      throw new Error(what);
    },
    universe: (id) => list.find((o) => o.id === id)?.blocks ?? null,
  };
  w = new World(slots(opts), { regions: l.regions, seed: l.seed });
  let sys: System;
  if (owned) sys = new Owned(w, v, { holdMs: l.holdMs, ...(sc.system === "O5" && { horizonMs: 5000, lowMs: 2000 }), ...(sc.system === "O4" && { copiesPerRegion: 4 }), ...sc.owned });
  else sys = new Fixed(w, v, list, l.holdMs);
  await w.sim.run(() => sys.start());
  await w.sim.advance(1000);
  const before = { m: w.sim.messages, r: w.sim.storage.rows };
  if (sc.cut) {
    const { region, from, to } = sc.cut;
    w.clock.after(from, () => void w!.cut.add(region));
    w.clock.after(to, () => w!.cut.clear());
  }
  const t = await run(w, sys, truth, l);
  truth.judge(t.asks);

  const seconds = (w.clock.t - t.zero) / 1000;
  const messages = w.sim.messages - before.m;
  const rows = w.sim.storage.rows - before.r;
  // Nodes that are awake: the fixed leaders, or one leader and the copies.
  const nodes = owned ? 1 + l.regions.length * (sc.system === "O4" ? 4 : 1) : list.length;
  const holds = t.asks.filter((a) => a.what !== "pay");
  // Not the refusals that a router knows by heart, and not the calls that failed.
  const real = holds.filter((a) => a.kind !== "failed" && a.t1 > a.t0);
  const ms = (xs: Ask[]) => xs.map((a) => a.t1 - a.t0);
  type Ask = (typeof t.asks)[number];
  const pays = t.asks.filter((a) => a.what === "pay" && a.kind !== "failed");
  const named = real.filter((a) => a.what === "named");
  const best = real.filter((a) => a.what !== "named");
  const none = holds.filter((a) => a.kind === "none");
  const at = (f: number) => (t.soldAt.length >= f * v.seats ? r1((t.soldAt[Math.ceil(f * v.seats) - 1]! - t.zero) / 1000) : 0);
  const [a, b] = [Math.floor(0.1 * t.soldAt.length), Math.floor(0.9 * t.soldAt.length)];
  /** Latest time at which somebody asked for n seats in a section, and got them. */
  const last = new Map<string, number>();
  for (const x of holds) if (x.kind === "ok" && x.section !== null) for (let n = 1; n <= x.n; n++) last.set(`${x.section} ${n}`, Math.max(last.get(`${x.section} ${n}`) ?? 0, x.t0));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((p, q) => p + q, 0) / xs.length : 0);
  const by = (f: (r: string) => number) => Object.fromEntries(l.regions.map((r) => [r, r1(f(r))]));
  const usd = messages * PRICE.request + rows * PRICE.row + nodes * seconds * PRICE.gb * PRICE.gbs;
  const failedShare = (inside: boolean) => {
    const c = sc.cut;
    if (!c) return 0;
    const during = holds.filter((x) => x.t0 - t.zero >= c.from && x.t0 - t.zero < c.to - 500 && (x.region === c.region) === inside);
    return r1(100 * mean(during.map((x) => Number(x.kind === "failed"))));
  };
  const failed = (code: string) => t.asks.filter((x) => x.code === code).length;
  return {
    system: sc.system, seed: l.seed,
    p50: r1(pct(ms(real), 0.5)), p99: r1(pct(ms(real), 0.99)),
    okP50: r1(pct(ms(best.filter((x) => x.kind === "ok")), 0.5)), okP99: r1(pct(ms(best.filter((x) => x.kind === "ok")), 0.99)),
    noP50: r1(pct(ms(best.filter((x) => x.kind === "none")), 0.5)), noP99: r1(pct(ms(best.filter((x) => x.kind === "none")), 0.99)),
    bestP50: r1(pct(ms(best), 0.5)), bestP99: r1(pct(ms(best), 0.99)),
    namedP50: r1(pct(ms(named), 0.5)), namedP99: r1(pct(ms(named), 0.99)),
    payP50: r1(pct(ms(pays), 0.5)), payP99: r1(pct(ms(pays), 0.99)),
    soldPerSec: b > a ? Math.round((1000 * (b - a)) / (t.soldAt[b]! - t.soldAt[a]!)) : 0,
    sold90: at(0.9), sold99: at(0.99), sold: t.soldAt.length, served: t.buyers.filter((x) => x.served).length,
    none: none.length, wrongNone: none.filter((x) => x.wrong).length, wrongAny: none.filter((x) => x.wrong && x.section === null).length,
    taken: holds.filter((x) => x.kind === "taken").length, overloaded: failed("overloaded"), busy: failed("busy"), unreachable: failed("unreachable"),
    overtaken: none.filter((x) => x.section !== null && (last.get(`${x.section} ${x.n}`) ?? 0) > x.t0).length,
    cutIn: failedShare(true), cutOut: failedShare(false),
    servedBy: by((r) => 100 * mean(t.buyers.filter((x) => x.region === r).map((x) => Number(x.served)))),
    rowBy: by((r) => mean(t.buyers.filter((x) => x.region === r && x.served).map((x) => x.row))),
    p50By: by((r) => pct(ms(real.filter((x) => x.region === r)), 0.5)),
    moves: sys.moves.blocks, asksForBlocks: sys.moves.asks, messages, rows, nodes, seconds: r1(seconds),
    usd: Math.round((1e6 * usd) / Math.max(1, t.soldAt.length / 1000)) / 1e6,
  };
}
