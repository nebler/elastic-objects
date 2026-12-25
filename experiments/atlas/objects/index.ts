/**
 * Nine small elastic objects, one per workload. The comments give the reason
 * for each method's class. `calls` and `rule` are for the repository's checker
 * (src/classify.ts).
 */
import { type Elastic, type Methods, type Settled, type Shape, counter, defineElastic, each, max, quantity, register, set, table } from "@rt/index.js";
import type { ExploreOptions } from "@rt/testing.js";

export const check = <S extends Shape, P, M extends Methods>(_: Elastic<S, P, M>, o: ExploreOptions<S, P, M>) => o;
const int = (r: () => number, n: number) => Math.floor(r() * n);

// ---- 1. live reactions / poll ---------------------------------------------------

export const Reactions = defineElastic({
  name: "Reactions",
  state: { counts: each(counter()), open: register(true) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({
    /** read: a count that is half a second old is fine. */
    totals: read((s) => Object.fromEntries([...s.counts.peekEntries()].map(([k, c]) => [k, c.peek()])) as Record<string, number>),
    /** merge: adding commutes. Votes that a copy accepts before it hears of the close still count. */
    react: merge((s, { emoji }: { emoji: string }) => {
      if (!s.open.peek()) return { counted: false };
      s.counts.at(emoji).add(1);
      return { counted: true };
    }),
    /** exclusive: a register. It cannot return the final tally: see the friction log. */
    close: exclusive((s) => s.open.set(false)),
  }),
});
export const reactionsCheck = check(Reactions, { params: undefined, calls: { react: (r) => ({ emoji: "ab"[int(r, 2)]! }), close: () => undefined } });

// ---- 2. auction with a soft close -----------------------------------------------

interface High {
  bidder: string;
  amount: number;
}
export const SOFT_MS = 2000;
export const Auction = defineElastic({
  name: "Auction",
  state: { high: register<High | null>(null), endsAt: register(0), bids: register(0) },
  create(s, p: { endsAt: number }) {
    s.endsAt.set(p.endsAt);
  },
  methods: ({ read, exclusive }) => ({
    /** read: a stale price costs the bidder a "too low". */
    view: read((s) => ({ high: s.high.peek(), endsAt: s.endsAt.peek(), bids: s.bids.peek() })),
    /** exclusive: each bid must beat the last one, and moves the end. */
    bid: exclusive((s, b: High, ctx) => {
      const [high, endsAt] = [s.high.value(), s.endsAt.value()];
      if (ctx.now >= endsAt) return { accepted: false as const, why: "closed" as const, amount: high?.amount ?? 0 };
      if (b.amount <= (high?.amount ?? 0)) return { accepted: false as const, why: "low" as const, amount: high!.amount };
      s.high.set(b);
      s.bids.set(s.bids.value() + 1);
      if (endsAt - ctx.now < SOFT_MS) s.endsAt.set(ctx.now + SOFT_MS);
      return { accepted: true as const, why: null, amount: b.amount };
    }),
  }),
});
export const auctionCheck = check(Auction, { params: { endsAt: 1e9 }, calls: { bid: (r) => ({ bidder: `b${int(r, 3)}`, amount: int(r, 10) }) } });

// ---- 3. leaderboard ---------------------------------------------------------------

export type Top = { player: string; score: number }[];
export const Leaderboard = defineElastic({
  name: "Leaderboard",
  state: { best: each(max()) },
  create() {},
  methods: ({ read, merge }) => ({
    /** read. There is no sorted field, so this looks at every player each time. */
    top: read((s, { n }: { n: number }): Top => [...s.best.peekEntries()].map(([player, m]) => ({ player, score: m.peek() })).sort((a, b) => b.score - a.score).slice(0, n)),
    /** merge: the best score only rises. */
    submit: merge((s, { player, score }: { player: string; score: number }) => s.best.at(player).raise(score)),
  }),
});
export const leaderboardCheck = check(Leaderboard, { params: undefined, calls: { submit: (r) => ({ player: `p${int(r, 3)}`, score: int(r, 9) }) } });

// ---- 4. token bucket ----------------------------------------------------------------

export const Bucket = defineElastic({
  name: "Bucket",
  state: { tokens: quantity(), window: register(0) },
  create(s, { burst }: { burst: number }) {
    s.tokens.put(burst);
  },
  methods: ({ merge, exclusive }) => ({
    /** merge: one token from this copy's share. */
    take: merge((s) => ({ allowed: s.tokens.take(1) !== null })),
    /** exclusive, and must see every take: the bucket has a lid. A cron calls it once a window. */
    refill: exclusive({ sees: "acknowledged" }, (s, { window, add, burst }: { window: number; add: number; burst: number }) => {
      if (window <= s.window.value()) return;
      s.window.set(window);
      s.tokens.put(Math.max(0, Math.min(add, burst - s.tokens.value())));
    }),
  }),
});
export const bucketCheck = check(Bucket, {
  params: { burst: 6 },
  calls: { take: () => undefined, refill: (r) => ({ window: 1 + int(r, 3), add: 4, burst: 6 }) },
  rule: (s) => s.tokens.value() >= 0 && s.tokens.value() <= 6,
});

// ---- 5. ad budget pacing --------------------------------------------------------------

export const Pacing = defineElastic({
  name: "Pacing",
  state: { released: quantity({ typicalTake: 20 }), slice: register(0), budgetLeft: register(0), wins: counter() },
  create(s, { budget }: { budget: number }) {
    s.budgetLeft.set(budget);
  },
  methods: ({ read, merge, exclusive }) => ({
    /** read: how much of the released money is unspent, for a dashboard. */
    status: read((s) => ({ unspent: s.released.peek(), budgetLeft: s.budgetLeft.peek(), wins: s.wins.peek() })),
    /** merge: cents from this copy's share. */
    spend: merge((s, { cents }: { cents: number }) => {
      if (!s.released.take(cents)) return { ok: false };
      s.wins.add(1);
      return { ok: true };
    }),
    /** exclusive: moves money from the day's budget into what may be spent now. A cron calls it. */
    release: exclusive((s, { slice, cents }: { slice: number; cents: number }) => {
      if (slice <= s.slice.value()) return;
      s.slice.set(slice);
      const n = Math.min(cents, s.budgetLeft.value());
      s.budgetLeft.set(s.budgetLeft.value() - n);
      s.released.put(n);
    }),
  }),
});
export const pacingCheck = check(Pacing, {
  params: { budget: 60 },
  calls: { spend: (r) => ({ cents: 1 + int(r, 6) }), release: (r) => ({ slice: 1 + int(r, 5), cents: 20 }) },
  rule: (s) => s.budgetLeft.value() >= 0 && s.released.value() + s.budgetLeft.value() <= 60,
});

// ---- 6. game economy: capped mint, trades ------------------------------------------------

export const Economy = defineElastic({
  name: "Economy",
  state: { supply: quantity(), minted: each(set<string>()), owner: table<{ player: string }>() },
  create(s, { cap }: { cap: number }) {
    s.supply.put(cap);
  },
  methods: ({ read, merge, exclusive }) => ({
    /** read: who has item n. */
    item: read((s, { item }: { item: string }) => ({ owner: s.owner.peek(item)?.player ?? [...s.minted.at(item).peek()][0] ?? null })),
    /** merge: the serial makes the item unique, so nobody else writes its row. */
    mint: merge((s, { player }: { player: string }) => {
      const got = s.supply.take(1);
      if (!got) return { item: null };
      const item = String(got.first);
      s.minted.at(item).add(player);
      return { item };
    }),
    /** exclusive: two buyers may want the same item. The first owner is merged data, so a new item may be unknown here for a moment. */
    trade: exclusive({ key: "item" }, (s, { item, from, to }: { item: string; from: string; to: string }) => {
      const owner = s.owner.get(item)?.player ?? [...s.minted.at(item).peek()][0];
      if (owner === undefined) return { done: false, why: "unknown item" };
      if (owner !== from) return { done: false, why: "not the owner" };
      s.owner.set(item, { player: to });
      return { done: true, why: null };
    }),
  }),
});
export const economyRule = (s: Settled<typeof Economy>, cap: number) => {
  const items = [...s.minted.entries()];
  return items.every(([, by]) => by.value().size === 1) && items.length + s.supply.value() === cap;
};
export const economyCheck = check(Economy, {
  params: { cap: 6 },
  calls: { mint: (r) => ({ player: `p${int(r, 3)}` }), trade: (r) => ({ item: String(int(r, 6)), from: `p${int(r, 3)}`, to: `p${int(r, 3)}` }) },
  rule: (s) => economyRule(s, 6),
});

// ---- 7. presence ------------------------------------------------------------------------------

export const TTL_MS = 10_000;
export const Presence = defineElastic({
  name: "Presence",
  /**
   * Per user twice the time of the last sign of life, plus 1 if it was a
   * leave. One field with a trick is half as slow as two clear ones. It only
   * grows: `each` cannot forget a key, so everybody who was ever here stays.
   */
  state: { last: each(max()) },
  create() {},
  methods: ({ read, merge }) => ({
    /** read: looks at everybody who was ever here. */
    online: read((s, _: unknown, ctx) => {
      let n = 0;
      for (const [, m] of s.last.peekEntries()) {
        const v = m.peek();
        if (v % 2 === 0 && ctx.now - v / 2 < TTL_MS) n++;
      }
      return { n };
    }),
    /** merge: the latest sign of life wins. */
    beat: merge((s, { user }: { user: string }, ctx) => s.last.at(user).raise(2 * Math.floor(ctx.now))),
    /** merge: a later heartbeat brings the user back. */
    leave: merge((s, { user }: { user: string }, ctx) => s.last.at(user).raise(2 * Math.floor(ctx.now) + 1)),
  }),
});
export const presenceCheck = check(Presence, { params: undefined, calls: { beat: (r) => ({ user: `u${int(r, 2)}` }), leave: (r) => ({ user: `u${int(r, 2)}` }) } });

// ---- 8. promo code: capped, one per user --------------------------------------------------------

export const Promo = defineElastic({
  name: "Promo",
  state: { stock: quantity(), claims: table<{ serial: number }>() },
  create(s, { cap }: { cap: number }) {
    s.stock.put(cap);
  },
  methods: ({ read, exclusive }) => ({
    /** read */
    left: read((s) => ({ left: s.stock.peek() })),
    /** exclusive: "one per user" is a uniqueness rule. */
    claim: exclusive({ key: "user" }, (s, { user }: { user: string }) => {
      if (s.claims.get(user)) return { got: false, why: "already" };
      const t = s.stock.take(1);
      if (!t) return { got: false, why: "none left" };
      s.claims.set(user, { serial: t.first });
      return { got: true, why: null };
    }),
  }),
});
export const promoCheck = check(Promo, { params: { cap: 4 }, calls: { claim: (r) => ({ user: `u${int(r, 6)}` }) }, rule: (s) => [...s.claims.entries()].length + s.stock.value() === 4 });

/** The same with `claim` as a merge that looks first. It compiles. The checker has to find it. */
export const PromoWrong = defineElastic({
  name: "PromoWrong",
  state: { stock: quantity(), claims: set<string>(), given: counter() },
  create(s, { cap }: { cap: number }) {
    s.stock.put(cap);
  },
  methods: ({ merge }) => ({
    claim: merge((s, { user }: { user: string }) => {
      if (s.claims.peekHas(user) || !s.stock.take(1)) return { got: false };
      s.claims.add(user);
      s.given.add(1);
      return { got: true };
    }),
  }),
});
export const promoWrongCheck = check(PromoWrong, { params: { cap: 4 }, calls: { claim: (r) => ({ user: `u${int(r, 3)}` }) }, rule: (s) => s.given.value() === s.claims.value().size });

// ---- 9. prepaid credits -------------------------------------------------------------------------

export const Wallet = defineElastic({
  name: "Wallet",
  state: { credit: quantity({ typicalTake: 20 }), usage: each(counter()), topUps: table<{ cents: number }>() },
  create(s, { cents }: { cents: number }) {
    s.credit.put(cents);
  },
  methods: ({ read, merge, exclusive }) => ({
    /** read */
    balance: read((s) => ({ cents: s.credit.peek() })),
    /** merge: cents from this copy's share, and a line for the invoice. */
    debit: merge((s, { cents, feature }: { cents: number; feature: string }) => {
      if (!s.credit.take(cents)) return { ok: false };
      s.usage.at(feature).add(cents);
      return { ok: true };
    }),
    /** exclusive: a payment provider repeats its webhooks, and a payment counts once. */
    topUp: exclusive((s, { payment, cents }: { payment: string; cents: number }) => {
      if (s.topUps.get(payment)) return;
      s.topUps.set(payment, { cents });
      s.credit.put(cents);
    }),
  }),
});
const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
export const walletRule = (s: Settled<typeof Wallet>, start: number) => s.credit.value() + sum([...s.usage.entries()].map(([, c]) => c.value())) === start + sum([...s.topUps.entries()].map(([, t]) => t.cents));
export const walletCheck = check(Wallet, {
  params: { cents: 30 },
  calls: { debit: (r) => ({ cents: 1 + int(r, 9), feature: "ab"[int(r, 2)]! }), topUp: (r) => ({ payment: `p${int(r, 3)}`, cents: 10 }) },
  rule: (s) => walletRule(s, 30),
});

// ---- two variants that compile, for the friction log --------------------------------------

/** A close that writes down the tally it can see. Votes that are still on their way are missing from it. */
export const ReactionsWrong = defineElastic({
  name: "ReactionsWrong",
  state: { votes: counter(), final: register<number | null>(null) },
  create() {},
  methods: ({ merge, exclusive }) => ({
    react: merge((s) => {
      if (s.final.peek() !== null) return { counted: false };
      s.votes.add(1);
      return { counted: true };
    }),
    close: exclusive((s) => {
      if (s.final.value() === null) s.final.set(s.votes.peek());
    }),
  }),
});
export const reactionsWrongCheck = check(ReactionsWrong, { params: undefined, calls: { react: () => undefined, close: () => undefined }, rule: (s) => s.final.value() === null || s.final.value() === s.votes.value() });

/** A refill that looks with `peek()` instead of asking for every take. I expected it to overfill. It cannot: a take that it has not heard of makes it put too few. */
export const BucketPeek = defineElastic({
  name: "BucketPeek",
  state: { tokens: quantity(), window: register(0) },
  create(s, { burst }: { burst: number }) {
    s.tokens.put(burst);
  },
  methods: ({ merge, exclusive }) => ({
    take: merge((s) => ({ allowed: s.tokens.take(1) !== null })),
    refill: exclusive((s, { window, burst }: { window: number; burst: number }) => {
      if (window <= s.window.value()) return;
      s.window.set(window);
      s.tokens.put(Math.max(0, burst - s.tokens.peek()));
    }),
  }),
});
export const bucketPeekCheck = check(BucketPeek, { params: { burst: 6 }, calls: { take: () => undefined, refill: (r) => ({ window: 1 + int(r, 3), burst: 6 }) }, rule: (s) => s.tokens.value() <= 6 });
