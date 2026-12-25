/** The nine workloads: how callers behave, the plain-code rules, the rivals, and the judge. */
import type { Config, DeepPartial } from "@rt/core/node.js";
import type { Elastic } from "@rt/index.js";
import type { Region } from "@rt/core/regions.js";
import * as o from "../objects/index.js";
import { CachedReads, Controller, Hashed, type Hub, type Logic, Outbox, type Part, Rollup, Spill } from "./rivals.js";
import { type Answer, type System, ZERO } from "./world.js";

export interface Load {
  rate: number;
  /** Length in ms. */
  ms: number;
}
export interface Entry {
  region: Region;
  m: string;
  a: any;
  t0: number;
  t1: number;
  ans: Answer;
}
export interface Verdict {
  /** What is wrong, in words. Empty: the rule held. */
  broken: string[];
  /** Share of the units that could have been given out that were. */
  served?: number;
  /** Share of reads that miss a write acknowledged more than a second before. */
  stale?: number;
  note?: string;
}
type Rand = () => number;
export interface Workload {
  name: string;
  /** The method that a user waits for, and the read. */
  main: string;
  read?: string;
  def: Elastic<any, any, any>;
  params(l: Load): unknown;
  /** Settings that I chose for this object after a look at the runtime's advice. "shipped" runs use none. */
  tuned: DeepPartial<Config>;
  /** Real CPU of one read, where it is more than the simulator's 1 ms (npm run cpu). */
  readCpuMs?(l: Load): number;
  /** The next call from a region. `mem` is what the callers know. `now` counts from the start. `here`: calls per second in this region now. */
  gen(r: Rand, region: Region, now: number, l: Load, mem: any, here: number): { m: string; a?: any };
  saw?(region: Region, m: string, a: any, value: any, mem: any): void;
  /** Calls by a clock, not by users. */
  cron?(l: Load): { at: number; m: string; a: any; elasticOnly?: boolean }[];
  shape(s: any): any;
  logic(l: Load): Logic;
  /** What the rival is, in a few words. */
  rival: string;
  make(seed: number, l: Load): System;
  judge(log: Entry[], final: any, l: Load, system: string): Verdict;
}

/** Objects that a region needs at its peak, which takes 70% of the traffic. Whoever sets up static shards has to know this. */
const perRegion = (l: Load) => Math.max(1, Math.ceil((l.rate * 0.7) / 600));
/** For quantities: the settings that the budget benchmark found. Some objects do better with others (src/tune.ts, one seed at 300/s). */
const QUANTITY: DeepPartial<Config> = { spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9, escrow: { horizonMs: 5000, lowWaterMs: 2000 } as any };
const EARLY: DeepPartial<Config> = { spawnOpsPerSec: 2 };
const int = (r: Rand, n: number) => Math.floor(r() * n);
const good = (log: Entry[], m: string, f: (v: any, a: any) => boolean = () => true) => log.filter((e) => e.m === m && e.ans.ok && f(e.ans.value, e.a));
const val = (e: Entry) => (e.ans as any).value;
/** Calls whose fate the caller does not know. The judge allows for them. */
const unsure = (log: Entry[], m: string) => log.filter((e) => e.m === m && !e.ans.ok && /unknown/.test((e.ans as any).why)).length;
const SECOND = 1000;

/** For each read: does it miss what was acknowledged over a second before? `floor` gives the least that it must show. */
function staleness(reads: Entry[], writes: Entry[], add: (acc: number, e: Entry) => number, shows: (e: Entry) => number) {
  const w = [...writes].sort((a, b) => a.t1 - b.t1);
  let [i, acc, bad] = [0, 0, 0];
  const rs = [...reads].sort((a, b) => a.t0 - b.t0);
  for (const r of rs) {
    while (i < w.length && w[i]!.t1 <= r.t0 - SECOND) acc = add(acc, w[i++]!);
    if (shows(r) < acc) bad++;
  }
  return rs.length ? bad / rs.length : 0;
}

/** Spending must never run ahead of what had been made available by then. */
function ahead(spends: { t: number; n: number }[], supply: { t: number; n: number }[]) {
  const all = [...supply.map((x) => ({ ...x })), ...spends.map((x) => ({ t: x.t, n: -x.n }))].sort((a, b) => a.t - b.t || b.n - a.n);
  let [left, worst] = [0, 0];
  for (const x of all) worst = Math.min(worst, (left += x.n));
  return -worst;
}

// ---- 1 -------------------------------------------------------------------------------------

const EMOJI = ["heart", "fire", "laugh", "clap"];
const addTo = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
  return into;
};
const total = (c: Record<string, number>) => Object.values(c).reduce((a, b) => a + b, 0);
const reactions: Workload = {
  name: "reactions",
  main: "react",
  read: "totals",
  def: o.Reactions,
  params: () => undefined,
  tuned: EARLY,
  gen: (r) => (r() < 0.5 ? { m: "react", a: { emoji: EMOJI[int(r, 4)] } } : { m: "totals" }),
  cron: (l) => [{ at: l.ms * 0.95, m: "close", a: undefined }],
  shape: (s) => Object.fromEntries([...s.counts.entries()].map(([k, c]: any) => [k, c.value()])),
  logic() {
    const c: Record<string, number> = {};
    let open = true;
    return {
      apply(m, a) {
        if (m === "totals") return { value: { ...c }, write: false };
        if (m === "close") return { value: (open = false), write: true };
        if (!open) return { value: { counted: false }, write: false };
        c[a.emoji] = (c[a.emoji] ?? 0) + 1;
        return { value: { counted: true }, write: true };
      },
      final: () => c,
    };
  },
  rival: "static shards per region, rolled up twice a second",
  make: (seed, l) => {
    const c: Record<string, number> = {};
    // The close goes through the hub like everything else.
    let open = true;
    const hub: Hub & { close(): void } = { add: (_, r) => void addTo(c, r), view: () => ({ c: { ...c }, open }), final: () => c, close: () => void (open = false) };
    const part = (): Part => {
      let [own, sent, seen, on]: [Record<string, number>, Record<string, number>, Record<string, number>, boolean] = [{}, {}, {}, true];
      return {
        apply(m, a) {
          if (m === "totals") return { value: addTo(addTo({ ...seen }, sent), own), write: false };
          if (m === "close") {
            hub.close();
            return { value: undefined, write: true };
          }
          if (!on) return { value: { counted: false }, write: false };
          own[a.emoji] = (own[a.emoji] ?? 0) + 1;
          return { value: { counted: true }, write: true };
        },
        report() {
          [sent, own] = [own, {}];
          return sent;
        },
        hear(v) {
          [seen, sent, on] = [v.c, {}, v.open];
        },
      };
    };
    return new Rollup(seed, hub, part, perRegion(l));
  },
  judge(log, final) {
    const yes = good(log, "react", (v) => v.counted);
    const diff = total(final) - yes.length;
    const broken = diff < 0 || diff > unsure(log, "react") ? [`${yes.length} votes acknowledged, ${total(final)} in the tally`] : [];
    return { broken, stale: staleness(good(log, "totals"), yes, (n) => n + 1, (e) => total(val(e))) };
  },
};

// ---- 2 -------------------------------------------------------------------------------------

const auctionLogic = (endsAt: number): Logic => {
  let [high, end, bids]: [any, number, number] = [null, endsAt, 0];
  return {
    apply(m, a, now) {
      if (m === "view") return { value: { high, endsAt: end, bids }, write: false };
      if (now >= end) return { value: { accepted: false, why: "closed", amount: high?.amount ?? 0 }, write: false };
      if (a.amount <= (high?.amount ?? 0)) return { value: { accepted: false, why: "low", amount: high.amount }, write: false };
      [high, bids] = [a, bids + 1];
      if (end - now < o.SOFT_MS) end = now + o.SOFT_MS;
      return { value: { accepted: true, why: null, amount: a.amount }, write: true };
    },
    final: () => ({ high, endsAt: end, bids }),
  };
};
const auctionEnd = (l: Load) => ZERO + 0.8 * l.ms;
const auction: Workload = {
  name: "auction",
  main: "bid",
  read: "view",
  def: o.Auction,
  params: (l) => ({ endsAt: auctionEnd(l) }),
  tuned: EARLY,
  // Bidders fall silent from 85% to 95% of the run, so that the auction can close, and then try again too late.
  gen(r, region, now, l, mem) {
    const quiet = now > 0.85 * l.ms && now < 0.95 * l.ms;
    if (r() < 0.9 || quiet) return { m: "view" };
    return { m: "bid", a: { bidder: `${region}${int(r, 100)}`, amount: (mem[region] ?? 0) + 1 + int(r, 20) } };
  },
  saw(region, m, _a, v, mem) {
    const seen = m === "view" ? (v?.high?.amount ?? 0) : v.amount;
    mem[region] = Math.max(mem[region] ?? 0, seen);
  },
  shape: (s) => ({ high: s.high.value(), endsAt: s.endsAt.value(), bids: s.bids.value() }),
  logic: (l) => auctionLogic(auctionEnd(l)),
  rival: "one writer, reads from a regional cache of 0.5 s",
  make: (seed, l) => new CachedReads(seed, auctionLogic(auctionEnd(l)), "view", perRegion(l)),
  judge(log, final, l) {
    const yes = good(log, "bid", (v) => v.accepted);
    const broken: string[] = [];
    const top = Math.max(0, ...yes.map((e) => e.a.amount));
    if (new Set(yes.map((e) => e.a.amount)).size !== yes.length) broken.push("two bids of the same amount were accepted");
    if ((final.high?.amount ?? 0) < top || (!unsure(log, "bid") && (final.high?.amount ?? 0) !== top)) broken.push(`best accepted bid ${top}, winner ${final.high?.amount}`);
    const late = yes.filter((e) => e.t0 > final.endsAt);
    if (late.length) broken.push(`${late.length} bids accepted after the end`);
    // In real time: a bid that began after another was accepted must be higher.
    const ends = [...yes].sort((a, b) => a.t1 - b.t1);
    let [i, floor, wrong] = [0, 0, 0];
    for (const e of [...yes].sort((a, b) => a.t0 - b.t0)) {
      while (i < ends.length && ends[i]!.t1 < e.t0) floor = Math.max(floor, ends[i++]!.a.amount);
      if (e.a.amount <= floor) wrong++;
    }
    if (wrong) broken.push(`${wrong} accepted bids were not higher than an earlier one`);
    const tries = good(log, "bid", (v) => v.why !== "closed").length;
    if (final.endsAt >= ZERO + l.ms) broken.push("the auction never closed");
    return { broken, stale: staleness(good(log, "view"), yes, (n, e) => Math.max(n, e.a.amount), (e) => val(e)?.high?.amount ?? 0), note: `${((100 * yes.length) / Math.max(1, tries)).toFixed(0)}% of bids in time were high enough` };
  },
};

// ---- 3 -------------------------------------------------------------------------------------

const PLAYERS = 1000;
const topOf = (best: Map<string, number>, n: number) => [...best].map(([player, score]) => ({ player, score })).sort((a, b) => b.score - a.score).slice(0, n);
const leaderboard: Workload = {
  name: "leaderboard",
  main: "submit",
  read: "top",
  readCpuMs: () => 2, // 1,000 players
  def: o.Leaderboard,
  params: () => undefined,
  tuned: EARLY,
  gen(r, _region, now, l) {
    if (r() < 0.5) return { m: "top", a: { n: 10 } };
    return { m: "submit", a: { player: `p${int(r, PLAYERS)}`, score: Math.floor((1000 + (1000 * now) / l.ms) * Math.sqrt(r())) } };
  },
  shape: (s) => Object.fromEntries([...s.best.entries()].map(([k, v]: any) => [k, v.value()])),
  logic() {
    const best = new Map<string, number>();
    return {
      apply(m, a) {
        if (m === "top") return { value: topOf(best, a.n), write: false };
        const better = a.score > (best.get(a.player) ?? -1);
        if (better) best.set(a.player, a.score);
        return { value: undefined, write: better };
      },
      final: () => Object.fromEntries(best),
    };
  },
  rival: "static shards per region, rolled up twice a second",
  make: (seed, l) => {
    const best = new Map<string, number>();
    const raise = (into: Map<string, number>, from: Iterable<[string, number]>) => {
      for (const [k, v] of from) if (v > (into.get(k) ?? -1)) into.set(k, v);
    };
    const hub: Hub = { add: (_, r) => raise(best, r), view: () => topOf(best, 10), final: () => Object.fromEntries(best) };
    const part = (): Part => {
      const own = new Map<string, number>();
      let news = new Map<string, number>();
      let top: { player: string; score: number }[] = [];
      return {
        apply(m, a) {
          if (m === "top") {
            const all = new Map(top.map((x) => [x.player, x.score]));
            raise(all, news);
            return { value: topOf(all, 10), write: false };
          }
          const better = a.score > (own.get(a.player) ?? -1);
          if (better) own.set(a.player, a.score), news.set(a.player, a.score);
          return { value: undefined, write: better };
        },
        report() {
          const r = news;
          news = new Map();
          return [...r];
        },
        hear: (v) => void (top = v),
      };
    };
    return new Rollup(seed, hub, part, perRegion(l));
  },
  judge(log, final) {
    const best = new Map<string, number>();
    const yes = good(log, "submit");
    for (const e of yes) best.set(e.a.player, Math.max(best.get(e.a.player) ?? -1, e.a.score));
    const lost = [...best].filter(([p, s]) => !(final[p] >= s)).length;
    return { broken: lost ? [`${lost} players' best scores are missing`] : [], stale: staleness(good(log, "top"), yes, (n, e) => Math.max(n, e.a.score), (e) => val(e)[0]?.score ?? 0) };
  },
};

// ---- 4 -------------------------------------------------------------------------------------

const limitOf = (l: Load) => Math.round(l.rate * 0.8);
const bucket: Workload = {
  name: "rate limit",
  main: "take",
  def: o.Bucket,
  params: (l) => ({ burst: limitOf(l) }),
  tuned: { ...QUANTITY, escrow: { horizonMs: 500, lowWaterMs: 250 } as any },
  gen: () => ({ m: "take" }),
  cron: (l) => Array.from({ length: Math.floor(l.ms / 1000) }, (_, i) => ({ at: i * 1000, m: "refill", a: { window: i, add: limitOf(l), burst: limitOf(l) }, elasticOnly: true })).slice(1),
  shape: () => null,
  logic(l) {
    let [tokens, at] = [limitOf(l), ZERO];
    return {
      apply(_m, _a, now) {
        tokens = Math.min(limitOf(l), tokens + ((now - at) / 1000) * limitOf(l));
        at = now;
        if (tokens < 1) return { value: { allowed: false }, write: false };
        tokens--;
        return { value: { allowed: true }, write: false }; // in memory: a restart gives at most one burst
      },
      final: () => null,
    };
  },
  rival: "a bucket per region, shares set by a controller each second",
  make: (seed, l) => new Controller(seed, { k: perRegion(l), perSec: limitOf(l), total: Infinity, lid: true, durable: false, cost: () => 1, reply: (allowed) => ({ allowed }), largest: 1 }),
  judge(log, _final, l) {
    const lim = limitOf(l);
    const yes = good(log, "take", (v) => v.allowed).map((e) => e.t1 - ZERO).sort((a, b) => a - b);
    // Most admitted in any window of 1 and of 5 seconds, against a full bucket plus the refill.
    const worst = [1, 5].map((w) => {
      let [i, most] = [0, 0];
      yes.forEach((t, j) => {
        while (yes[i]! < t - w * 1000) i++;
        most = Math.max(most, j - i + 1);
      });
      return most / (lim * (1 + w));
    });
    const over = Math.max(...worst) - 1;
    const can = Math.min(log.length, lim * (l.ms / 1000));
    return { broken: over > 0.05 ? [`${(100 * over).toFixed(0)}% over the limit`] : [], served: Math.min(1, yes.length / can) };
  },
};

// ---- 5 -------------------------------------------------------------------------------------

const cents = (r: Rand) => 5 + int(r, 36);
const MEAN = 22.5;
const PACE = 0.7;
const sliceOf = (l: Load) => Math.round(l.rate * 0.95 * MEAN * PACE);
const slices = (l: Load) => Math.floor(l.ms / 1000);
const pacing: Workload = {
  name: "ad pacing",
  main: "spend",
  read: "status",
  def: o.Pacing,
  params: (l) => ({ budget: sliceOf(l) * slices(l) }),
  tuned: { ...QUANTITY, escrow: { exhaustedBackoffMs: 500 } as any },
  gen: (r) => (r() < 0.05 ? { m: "status" } : { m: "spend", a: { cents: cents(r) } }),
  cron: (l) => Array.from({ length: slices(l) }, (_, i) => ({ at: i * 1000, m: "release", a: { slice: i + 1, cents: sliceOf(l) }, elasticOnly: true })),
  shape: (s) => ({ left: s.released.value() + s.budgetLeft.value() }),
  logic(l) {
    let [slice, left] = [0, 0];
    return {
      apply(m, a, now) {
        const due = Math.min(slices(l), Math.floor((now - ZERO) / 1000) + 1);
        left += (due - slice) * sliceOf(l);
        slice = due;
        if (m === "status") return { value: { unspent: left }, write: false };
        if (left < a.cents) return { value: { ok: false }, write: false };
        left -= a.cents;
        return { value: { ok: true }, write: true };
      },
      final: () => null,
    };
  },
  rival: "a budget per region, shares set by a controller each second",
  make: (seed, l) =>
    new Controller(seed, { k: perRegion(l), perSec: sliceOf(l), total: sliceOf(l) * slices(l), lid: false, durable: true, cost: (m, a) => (m === "spend" ? a.cents : null), reply: (ok) => ({ ok }), largest: 40 }),
  judge(log, _final, l) {
    const yes = good(log, "spend", (v) => v.ok);
    const spent = yes.reduce((n, e) => n + e.a.cents, 0);
    const over = ahead(yes.map((e) => ({ t: e.t1, n: e.a.cents })), Array.from({ length: slices(l) }, (_, i) => ({ t: ZERO + i * 1000, n: sliceOf(l) })));
    const wanted = log.filter((e) => e.m === "spend").reduce((n, e) => n + e.a.cents, 0);
    return { broken: over > 0 ? [`${over} cents ahead of the schedule`] : [], served: spent / Math.min(wanted, sliceOf(l) * slices(l)) };
  },
};

// ---- 6 -------------------------------------------------------------------------------------

const capOf = (l: Load) => Math.round(((l.rate * l.ms) / 1000) * 0.4 * 0.7);
const economyLogic = (cap: number, first = 0): Logic => {
  const owner = new Map<string, string>();
  let next = 0;
  return {
    apply(m, a) {
      if (m === "item") return { value: { owner: owner.get(a.item) ?? null }, write: false };
      if (m === "mint") {
        if (next >= cap) return { value: { item: null }, write: false };
        const item = String(first + next++);
        owner.set(item, a.player);
        return { value: { item }, write: true };
      }
      if (!owner.has(a.item)) return { value: { done: false, why: "unknown item" }, write: false };
      if (owner.get(a.item) !== a.from) return { value: { done: false, why: "not the owner" }, write: false };
      owner.set(a.item, a.to);
      return { value: { done: true, why: null }, write: true };
    },
    final: () => Object.fromEntries(owner),
  };
};
const economy: Workload = {
  name: "game economy",
  main: "mint",
  read: "item",
  def: o.Economy,
  params: (l) => ({ cap: capOf(l) }),
  tuned: { ...QUANTITY, leaderMinOpsPerSec: 2 },
  gen(r, region, _now, _l, mem) {
    const items: { item: string; owner: string }[] = (mem.items ??= []);
    const x = r();
    const player = () => `${region}${int(r, 500)}`;
    if (x < 0.4 || !items.length) return { m: "mint", a: { player: player() } };
    // People trade what they got lately more than what they got long ago.
    const it = items[items.length - 1 - Math.floor(items.length * r() * r())]!;
    if (x < 0.8) return { m: "item", a: { item: it.item } };
    return { m: "trade", a: { item: it.item, from: it.owner, to: player() } };
  },
  saw(_region, m, a, v, mem) {
    if (m === "mint" && v.item !== null) {
      const it = { item: v.item, owner: a.player };
      mem.items.push(it);
      (mem.by ??= new Map()).set(v.item, it);
    }
    if (m === "trade" && v.done) mem.by.get(a.item).owner = a.to;
  },
  shape: (s) => Object.fromEntries([...s.minted.entries()].map(([i, by]: any) => [i, s.owner.get(i)?.player ?? [...by.value()].join("|")])),
  logic: (l) => economyLogic(capOf(l)),
  rival: "stock split over regional objects that keep their own items; when empty, ask the next one",
  make(seed, l) {
    const cap = capOf(l);
    const n = 3 * perRegion(l);
    const from = (i: number) => Math.floor((cap * i) / n);
    const homeOf = (a: any) => {
      let i = Math.floor((Number(a.item) * n) / cap);
      while (i + 1 < n && Number(a.item) >= from(i + 1)) i++;
      while (Number(a.item) < from(i)) i--;
      return i;
    };
    return new Spill(seed, perRegion(l), (i) => economyLogic(from(i + 1) - from(i), from(i)), { takes: "mint", soldOut: (v) => v.item === null, homeOf });
  },
  judge(log, final, l) {
    const owners: Record<string, string> = Array.isArray(final) ? Object.assign({}, ...final) : final;
    const minted = good(log, "mint", (v) => v.item !== null);
    const broken: string[] = [];
    if (new Set(minted.map((e) => val(e).item)).size !== minted.length) broken.push("an item was minted twice");
    if (Object.keys(owners).length > capOf(l)) broken.push("more items than the cap");
    // Trades of one item are a chain: each buyer sells at most as often as he got it.
    const flow = new Map<string, Map<string, number>>();
    const bump = (i: string, p: string, d: number) => {
      const f = flow.get(i) ?? new Map<string, number>();
      flow.set(i, f.set(p, (f.get(p) ?? 0) + d));
    };
    for (const e of minted) bump(val(e).item, e.a.player, 1);
    const trades = good(log, "trade", (v) => v.done);
    for (const e of trades) bump(e.a.item, e.a.from, -1), bump(e.a.item, e.a.to, 1);
    if (!unsure(log, "trade")) {
      const wrong = [...flow].filter(([i, f]) => [...f].some(([p, n]) => n !== (owners[i] === p ? 1 : 0))).length;
      if (wrong) broken.push(`${wrong} items are not with the last buyer`);
    }
    const asked = good(log, "trade").length;
    const unknown = good(log, "trade", (v) => v.why === "unknown item").length;
    return { broken, served: minted.length / Math.min(capOf(l), log.filter((e) => e.m === "mint").length), note: `${((100 * unknown) / Math.max(1, asked)).toFixed(1)}% of trades refused as "unknown item"` };
  },
};

// ---- 7 -------------------------------------------------------------------------------------

const BEAT_SEC = 5;
class Room {
  beat = new Map<string, number>();
  left = new Map<string, number>();
  apply(m: string, user: string, at: number) {
    if (m === "beat") {
      this.left.delete(user);
      this.beat.delete(user); // to the end: the map stays sorted by time
      this.beat.set(user, at);
    } else this.beat.delete(user);
  }
  count(now: number) {
    for (const [u, t] of this.beat) {
      if (now - t < o.TTL_MS) break;
      this.beat.delete(u);
    }
    return this.beat.size;
  }
}
const presence: Workload = {
  name: "presence",
  main: "beat",
  read: "online",
  // Everybody who was ever here: about 50, 1,500 and 15,000 keys.
  readCpuMs: (l) => (l.rate < 100 ? 1 : l.rate < 1000 ? 2 : 25),
  def: o.Presence,
  params: () => undefined,
  tuned: EARLY,
  gen(r, region, _now, _l, mem, here) {
    const x = r();
    if (x < 0.1) return { m: "online" };
    const pool = Math.max(1, Math.ceil(here * 0.88 * BEAT_SEC));
    if (x < 0.12) return { m: "leave", a: { user: `${region}${int(r, pool)}` } };
    const i = (mem[region] = ((mem[region] ?? -1) + 1) % pool);
    return { m: "beat", a: { user: `${region}${i}` } };
  },
  shape: (s) => [...s.last.entries()].filter(([, m]: any) => m.value() % 2 === 0).length,
  logic() {
    const room = new Room();
    return {
      apply(m, a, now) {
        if (m === "online") return { value: { n: room.count(now) }, write: false };
        room.apply(m, a.user, now);
        return { value: undefined, write: false }; // in memory: heartbeats come again
      },
      final: () => null,
    };
  },
  rival: "a member list per region in memory, counts rolled up twice a second",
  make: (seed, l) => {
    const counts = new Map<number, number>();
    const all = () => [...counts.values()].reduce((a, b) => a + b, 0);
    // One list per region: several objects would see one user's heartbeats in several places.
    // At 3,000 a second a region needs four, so callers go to one by user.
    const rooms: Room[] = [];
    const k = perRegion(l);
    const sys = new (class extends Rollup {
      protected override near(region: Region) {
        const here = this.shards.filter((x) => x.region === region);
        return here[this.next % here.length]!;
      }
      next = 0;
      override call(region: Region, m: string, a: any) {
        this.next = m === "online" ? Math.floor(this.rand() * k) : Number(/\d+$/.exec(a.user)![0]);
        return super.call(region, m, a);
      }
    })(
      seed,
      { add: (i, n) => void counts.set(i, n), view: all, final: () => null },
      () => {
        const room = new Room();
        rooms.push(room);
        let others = 0;
        let told = 0;
        return {
          apply(m, a, now) {
            if (m === "online") return { value: { n: others + room.count(now) }, write: false };
            room.apply(m, a.user, now);
            return { value: undefined, write: false };
          },
          report: (now) => (told = room.count(now)),
          hear: (n) => void (others = n - told),
        };
      },
      k,
    );
    // Counts change without a write to the disk, so they are always reported.
    for (const x of (sys as any).shards) Object.defineProperty(x.s, "dirty", { get: () => true, set: () => {} });
    return sys;
  },
  judge(log) {
    // Who was really there, as far as anybody could know, at a sample of the reads.
    const ev = log.filter((e) => e.ans.ok && e.m !== "online").sort((a, b) => a.t1 - b.t1);
    const reads = good(log, "online").sort((a, b) => a.t0 - b.t0).filter((e) => e.t0 > ZERO + 12_000);
    const step = Math.max(1, Math.floor(reads.length / 300));
    const last = new Map<string, number>();
    let i = 0;
    const errors: number[] = [];
    reads.forEach((r, j) => {
      while (i < ev.length && ev[i]!.t1 <= r.t0) {
        const e = ev[i++]!;
        e.m === "beat" ? last.set(e.a.user, e.t1) : last.delete(e.a.user);
      }
      if (j % step) return;
      let n = 0;
      for (const t of last.values()) if (r.t0 - t < o.TTL_MS) n++;
      errors.push(Math.abs(val(r).n - n) / Math.max(1, n));
    });
    errors.sort((a, b) => a - b);
    const p95 = errors[Math.floor(errors.length * 0.95)] ?? 0;
    return { broken: p95 > 0.1 ? [`the count is off by ${(100 * p95).toFixed(0)}% (95th percentile)`] : [], note: `count off by ${(100 * p95).toFixed(1)}% at the 95th percentile` };
  },
};

// ---- 8 -------------------------------------------------------------------------------------

const promoCap = (l: Load) => Math.round(((l.rate * l.ms) / 1000) * 0.7 * 0.6);
const promoLogic = (cap: number): Logic => {
  const has = new Set<string>();
  return {
    apply(m, a) {
      if (m === "left") return { value: { left: cap - has.size }, write: false };
      if (has.has(a.user)) return { value: { got: false, why: "already" }, write: false };
      if (has.size >= cap) return { value: { got: false, why: "none left" }, write: false };
      has.add(a.user);
      return { value: { got: true, why: null }, write: true };
    },
    final: () => has.size,
  };
};
const promo: Workload = {
  name: "promo code",
  main: "claim",
  read: "left",
  def: o.Promo,
  params: (l) => ({ cap: promoCap(l) }),
  tuned: { ...EARLY },
  // One claim in ten is a second try by somebody who claimed lately, maybe from another region.
  gen(r, _region, _now, _l, mem) {
    if (r() < 0.3) return { m: "left" };
    const n = (mem.n ??= 0);
    const user = n > 50 && r() < 0.1 ? n - 1 - int(r, 50) : mem.n++;
    return { m: "claim", a: { user: `u${user}` } };
  },
  shape: (s) => [...s.claims.entries()].length,
  logic: (l) => promoLogic(promoCap(l)),
  rival: "one writer with a read cache of 0.5 s per region; at 3,000/s, objects by hash of the user, each with a part of the stock",
  make: (seed, l) => l.rate < 600 ? new CachedReads(seed, promoLogic(promoCap(l)), "left", perRegion(l)) : new Hashed(seed, Math.max(1, Math.ceil(l.rate / 600)), (i, n) => promoLogic(Math.floor((promoCap(l) * (i + 1)) / n) - Math.floor((promoCap(l) * i) / n)), (a) => a?.user),
  judge(log, final, l) {
    const yes = good(log, "claim", (v) => v.got);
    const count = Array.isArray(final) ? final.reduce((a, b) => a + b, 0) : final;
    const broken: string[] = [];
    if (new Set(yes.map((e) => e.a.user)).size !== yes.length) broken.push("a user got two");
    if (count > promoCap(l)) broken.push("more codes than the cap");
    if (count < yes.length) broken.push("a claim is lost");
    const users = new Set(log.filter((e) => e.m === "claim").map((e) => e.a.user)).size;
    return { broken, served: yes.length / Math.min(users, promoCap(l)) };
  },
};

// ---- 9 -------------------------------------------------------------------------------------

const walletAll = (l: Load) => ((l.rate * l.ms) / 1000) * 0.9 * MEAN;
const walletStart = (l: Load) => Math.round(walletAll(l) * 0.4);
const walletTop = (l: Load) => Math.round(walletAll(l) * 0.25);
const wallet: Workload = {
  name: "credits wallet",
  main: "debit",
  read: "balance",
  def: o.Wallet,
  params: (l) => ({ cents: walletStart(l) }),
  tuned: { ...QUANTITY, escrow: { exhaustedBackoffMs: 500 } as any },
  gen: (r) => (r() < 0.1 ? { m: "balance" } : { m: "debit", a: { cents: cents(r), feature: `f${int(r, 5)}` } }),
  // It is empty from about 65% to 70% of the run, and again from about 95%.
  cron: (l) => [0.35, 0.7].map((x, i) => ({ at: x * l.ms, m: "topUp", a: { payment: `pay${i}`, cents: walletTop(l) } })),
  shape: (s) => ({ left: s.credit.value(), used: [...s.usage.entries()].reduce((n: number, [, c]: any) => n + c.value(), 0) }),
  logic(l) {
    let [left, used] = [walletStart(l), 0];
    const seen = new Set<string>();
    return {
      apply(m, a) {
        if (m === "balance") return { value: { cents: left }, write: false };
        if (m === "topUp") {
          if (!seen.has(a.payment)) seen.add(a.payment), (left += a.cents);
          return { value: undefined, write: true };
        }
        if (left < a.cents) return { value: { ok: false }, write: false };
        left -= a.cents;
        used += a.cents;
        return { value: { ok: true }, write: true };
      },
      final: () => ({ left, used }),
    };
  },
  // With a margin of 1.5 s of spending and no floor, this design overspent by 7 cents at 10/s on seed 3. It has no hard bound.
  rival: "one balance; far from empty, a region accepts alone and reports twice a second",
  make: (seed, l) => new Outbox(seed, { k: perRegion(l), start: walletStart(l), safety: 1000 + l.rate * MEAN * 1.5 }),
  judge(log, final, l) {
    const yes = good(log, "debit", (v) => v.ok);
    const spent = yes.reduce((n, e) => n + e.a.cents, 0);
    const over = ahead(yes.map((e) => ({ t: e.t1, n: e.a.cents })), [{ t: ZERO, n: walletStart(l) }, ...wallet.cron!(l).map((c) => ({ t: ZERO + c.at, n: c.a.cents }))]);
    const broken: string[] = [];
    if (over > 0 || final.left < 0) broken.push(`overspent by ${Math.max(over, -final.left)} cents`);
    if (final.used < spent || (!unsure(log, "debit") && final.used !== spent)) broken.push(`${spent} cents acknowledged, ${final.used} on the invoice`);
    const wanted = log.filter((e) => e.m === "debit").reduce((n, e) => n + e.a.cents, 0);
    return { broken, served: spent / Math.min(wanted, walletStart(l) + 2 * walletTop(l)) };
  },
};

export const WORKLOADS: Workload[] = [reactions, auction, leaderboard, bucket, pacing, economy, presence, promo, wallet];
