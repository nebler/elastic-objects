/**
 * One prepaid allowance, as an elastic object. Amounts are whole units; the
 * service uses micro-dollars (1,000,000 = $1).
 *
 *   merge      reserve                                   in the caller's region, from its share
 *   exclusive  settle, release, topUp, tend, page, forget   ordered at the leader; nobody's model call waits for them
 *   read       status
 *
 * A hold has one of these states, and only the leader changes it:
 *
 *   open ──▶ settled | released                          final
 *     └────▶ expired ──▶ settled | released              a caller that was late, once
 *
 * `occupied(hold)` is what a hold keeps from the pool: its amount while open,
 * its charge afterwards. Every transition moves the difference and nothing
 * else, in one exclusive step, so it cannot be paid back twice. The books:
 *
 *   free + open holds + charged + lapsed = minted + debt
 *
 * Only exclusive methods put units, and merges only take. So what the leader
 * knows to be free is never less than what is free, and a refill up to the
 * limit needs no answer from any copy.
 */
import { type View, defineElastic, each, log, quantity, register, table } from "../../../runtime/src/index.js";
import { type Refill, periodAt } from "./period.js";

/** The runtime's limit for one take. */
const CHUNK = 1_000_000;
/** The most one hold can be: 100 takes. */
export const MAX_HOLD = 100 * CHUNK;
export const MAX_BATCH = 200;
const BUCKETS = 32;
const SWEEP = 1000;
/** Receipts stay at least this long, so that a repeated settle finds its answer. */
export const KEEP_RECEIPTS_MS = 10 * 60_000;

export interface Terms {
  /** First amount, and the limit per period if `refill` is set. */
  amount: number;
  /** Without it the allowance is a fixed sum that only `topUp` adds to. */
  refill?: Refill;
  /**
   * What an expired hold costs. The caller died, so nobody knows whether the
   * provider charged for the call.
   *   "charge" (default)  all of it, until a late settle says better. Keeps the bound.
   *   "refund"            nothing. Frees the money, and a call that did run goes uncounted unless it is settled late.
   */
  onExpire?: "charge" | "refund";
  /** Longest life of a hold. Default: 1 hour. */
  maxTtlMs?: number;
}
export interface CreateParams extends Terms {
  /** The caller's clock. Needed with `refill`: the first period is the one it falls in. */
  now?: number;
}

export interface Hold {
  id: string;
  /** Unique per reservation: the way back to a hold whose answer was lost. */
  token: string;
  /** The caller's name for the call to the provider. Not looked at. */
  call: string;
  amount: number;
  at: number;
  expiresAt: number;
  region: string;
  /** The refill period that this copy knew of. */
  period: number;
  meta?: string;
}
export type Closed = "settled" | "released" | "expired";
/** What became of one hold. */
export interface Receipt extends Hold {
  kind: "hold";
  seq: number;
  state: Closed;
  charge: number;
  /** Part of the charge that the allowance could not pay. */
  uncovered: number;
  /** Refund of an earlier period, which does not come back. */
  lapsed: number;
  closedAt: number;
  /** The row that this one replaces: the hold had expired before. */
  was?: { seq: number; charge: number; uncovered: number; lapsed: number };
}
/** New money: a top-up, a refill, or the first amount. */
export interface Grant {
  kind: "grant";
  seq: number;
  ref: string;
  amount: number;
  closedAt: number;
}
export type Entry = Receipt | Grant;

export interface Books {
  /** Number of the newest entry. Entries are numbered without gaps. */
  seq: number;
  minted: number;
  charged: number;
  lapsed: number;
  /** Charges that the allowance could not pay: outstanding, and ever. Money that arrives pays them first. */
  debt: number;
  uncovered: number;
  expired: number;
}

export type Close =
  | { status: Closed; charge: number; uncovered: number; seq: number; repeated?: true }
  /** It was closed before in another way, and that stays. */
  | { status: "conflict"; state: Closed; charge: number }
  /** Not here yet (a reservation reaches the leader after a moment), or long gone. */
  | { status: "unknown_hold" };

/** `reserve` refuses by throwing: nothing is stored, and the same token may try again after a top-up. */
export type Refusal = "exhausted" | "in_debt" | "bad_request";
const refuse = (why: Refusal, detail = ""): never => {
  throw new Error(`allowance:${why}${detail && `: ${detail}`}`);
};
export const refusalOf = (e: unknown): Refusal | null => (/allowance:(exhausted|in_debt|bad_request)/.exec(String((e as Error)?.message ?? e))?.[1] as Refusal | undefined) ?? null;

const whole = (n: unknown, min: number, max: number, what: string): number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max ? n : refuse("bad_request", `${what} must be a whole number from ${min} to ${max}`);
const short = (s: unknown, max: number, what: string): string => (typeof s === "string" && s.length > 0 && s.length <= max ? s : refuse("bad_request", `${what} must be a text of 1 to ${max} characters`));

/** FNV-1a. A hold is found by its token or its own id without looking at every hold. */
const bucketOf = (token: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 0x01000193);
  return String((h >>> 0) % BUCKETS);
};
const bucketIn = (hold: string) => hold.slice(0, hold.indexOf("."));

export function defineAllowance<Name extends string>(
  name: Name,
  /** Usual size of one hold. It sizes the shares that regions keep. Default: 5,000 ($0.005). */
  { typicalHold = 5_000 }: { typicalHold?: number } = {},
) {
  const state = {
    free: quantity({ typicalTake: Math.min(typicalHold, CHUNK) }),
    terms: register<{ limit: number; refill: Refill | null; onExpire: "charge" | "refund"; maxTtlMs: number }>({ limit: 0, refill: null, onExpire: "charge", maxTtlMs: 0 }),
    period: register({ n: 0, endsAt: 0 }),
    books: register<Books>({ seq: 0, minted: 0, charged: 0, lapsed: 0, debt: 0, uncovered: 0, expired: 0 }),
    holds: each(log<Hold>()),
    /** By hold id, or "+<ref>" for new money. */
    entries: table<Entry>(),
    /** Every top-up ever, so that a repeated one is found. One small row each. */
    refs: table<number>(),
  };
  type S = View<typeof state, "exclusive">;

  return defineElastic({
    name,
    state,
    create(s, p: CreateParams) {
      whole(p.amount, 0, Number.MAX_SAFE_INTEGER / 1024, "amount");
      const refill = p.refill ?? null;
      if (refill) {
        whole(p.now, 0, Number.MAX_SAFE_INTEGER, "now (needed with refill)");
        s.period.set(periodAt(refill, p.now!));
      }
      s.terms.set({ limit: p.amount, refill, onExpire: p.onExpire ?? "charge", maxTtlMs: whole(p.maxTtlMs ?? 3_600_000, 1, 30 * 86_400_000, "maxTtlMs") });
      s.free.put(p.amount);
      const first: Grant = { kind: "grant", seq: 1, ref: "create", amount: p.amount, closedAt: p.now ?? 0 };
      s.entries.set("+create", first);
      s.books.set({ ...s.books.value(), seq: 1, minted: p.amount });
    },
    methods: ({ read, merge, exclusive }) => {
      /**
       * Money that one run gives back, on its way to the pool. The run itself
       * cannot take what it has put, so later items of a batch use this first.
       */
      interface Work { s: S; now: number; back: number; asDebt: boolean }
      const work = <R>(s: S, now: number, asDebt: boolean, f: (w: Work) => R): R => {
        const w: Work = { s, now, back: 0, asDebt };
        const out = f(w);
        if (w.back) s.free.put(w.back);
        return out;
      };

      /** New money pays debts first. */
      const mint = (w: Work, ref: string, amount: number) => {
        const { s, now } = w;
        const b = s.books.value();
        const pay = Math.min(b.debt, amount);
        w.back += amount - pay;
        s.entries.set(`+${ref}`, { kind: "grant", seq: b.seq + 1, ref, amount, closedAt: now });
        s.books.set({ ...b, seq: b.seq + 1, minted: b.minted + amount, debt: b.debt - pay });
      };

      /** Begin the next period if it is time. Raises what is free to the limit; never lowers it. */
      const roll = (w: Work): number => {
        const { s, now } = w;
        const { refill, limit } = s.terms.value();
        if (!refill) return 0;
        const next = periodAt(refill, now);
        if (next.n <= s.period.value().n) return 0;
        s.period.set(next);
        // `peek` can only miss takes, so this is never too much.
        const add = Math.max(0, limit - s.free.peek());
        if (add) mint(w, `period-${next.n}`, add);
        return add;
      };

      /** The one place where a hold changes state. */
      const close = (w: Work, hold: Hold, had: Receipt | undefined, state: Closed, charge: number): Close => {
        const { s, now } = w;
        const b = { ...s.books.value() };
        const occupied = had ? had.charge : hold.amount;
        const back = Math.max(0, occupied - charge);
        const pay = Math.min(b.debt, back);
        // A period's money does not outlive it.
        const lapsed = hold.period === s.period.value().n ? 0 : back - pay;
        w.back += back - pay - lapsed;
        const extra = Math.max(0, charge - occupied);
        const near = Math.min(extra, w.back);
        w.back -= near;
        let uncovered = extra - near;
        while (uncovered > 0 && !w.asDebt) {
          const n = Math.min(uncovered, CHUNK);
          if (!s.free.take(n)) break;
          uncovered -= n;
        }
        b.seq++;
        b.charged += charge - (had?.charge ?? 0);
        b.lapsed += lapsed;
        b.debt += uncovered - pay;
        b.uncovered += uncovered;
        b.expired += (state === "expired" ? 1 : 0) - (had ? 1 : 0);
        s.books.set(b);
        const { id, token, call, amount, at, expiresAt, region, period, meta } = hold;
        const total = { uncovered: uncovered + (had?.uncovered ?? 0), lapsed: lapsed + (had?.lapsed ?? 0) };
        s.entries.set(id, {
          kind: "hold", id, token, call, amount, at, expiresAt, region, period, ...(meta !== undefined && { meta }),
          seq: b.seq, state, charge, ...total, closedAt: now,
          ...(had && { was: { seq: had.seq, charge: had.charge, uncovered: had.uncovered, lapsed: had.lapsed } }),
        });
        return { status: state, charge, uncovered: total.uncovered, seq: b.seq };
      };

      const receipt = (s: S, id: string) => s.entries.get(id) as Receipt | undefined;
      /** Forget the records of closed holds. Their receipts say what became of them. */
      const tidy = (s: S, bucket: string) => s.holds.at(bucket).dropWhile((h) => receipt(s, h.id) !== undefined);

      const sweep = (w: Work): number => {
        const { s, now } = w;
        let n = 0;
        const { onExpire } = s.terms.value();
        for (const [bucket, holds] of s.holds.peekEntries()) {
          const due = holds.peek().filter((h) => h.expiresAt <= now && !receipt(s, h.id)).slice(0, SWEEP - n);
          for (const h of due) close(w, h, undefined, "expired", onExpire === "charge" ? h.amount : 0);
          if (due.length) tidy(s, bucket);
          if ((n += due.length) >= SWEEP) break;
        }
        return n;
      };

      const finish = (w: Work, id: string, state: "settled" | "released", charge: number): Close => {
        const { s } = w;
        const had = receipt(s, id);
        if (had && had.state !== "expired") return had.state === state && had.charge === charge ? { status: state, charge, uncovered: had.uncovered, seq: had.seq, repeated: true } : { status: "conflict", state: had.state, charge: had.charge };
        const hold = had ?? s.holds.at(bucketIn(id)).peek().find((h) => h.id === id);
        return hold ? close(w, hold, had, state, charge) : { status: "unknown_hold" };
      };
      const batch = <T>(items: T[]): T[] => (Array.isArray(items) && items.length <= MAX_BATCH ? items : refuse("bad_request", `items must be a list of at most ${MAX_BATCH}`));

      return {
        /**
         * Hold `amount` before the call is made. Call it with the key
         * `reserve:<token>`. It throws if there is not enough: see `refusalOf`.
         */
        reserve: merge((s, a: { token: string; call: string; amount: number; ttlMs: number; meta?: string }, ctx) => {
          short(a.token, 100, "token");
          short(a.call, 200, "call");
          whole(a.amount, 1, MAX_HOLD, "amount");
          whole(a.ttlMs, 1, s.terms.peek().maxTtlMs, "ttlMs");
          if (a.meta !== undefined) short(a.meta, 500, "meta");
          // Only a hint, since debt is written at the leader. It stops a run of too low estimates soon, not at once.
          if (s.books.peek().debt > 0) refuse("in_debt");
          let serial = -1;
          for (let left = a.amount; left > 0; left -= CHUNK) {
            const got = s.free.take(Math.min(left, CHUNK));
            if (!got) return refuse("exhausted");
            if (serial < 0) serial = got.first;
          }
          const bucket = bucketOf(a.token);
          // No two takes ever get the same serial, so the id is unique without asking anyone.
          const id = `${bucket}.${serial}`;
          const expiresAt = ctx.now + a.ttlMs;
          s.holds.at(bucket).append({ id, token: a.token, call: a.call, amount: a.amount, at: ctx.now, expiresAt, region: ctx.region, period: s.period.peek().n, ...(a.meta !== undefined && { meta: a.meta }) });
          return { hold: id, amount: a.amount, expiresAt };
        }),

        /**
         * What the calls really cost. Safe to repeat. More than was held is
         * taken from the allowance, and what it cannot pay becomes debt.
         * `asDebt` does not look for the money: use it if a region is cut off.
         */
        settle: exclusive((s, { items, asDebt }: { items: { hold: string; used: number }[]; asDebt?: boolean }, ctx): Close[] => {
          for (const i of batch(items)) whole(i.used, 0, Number.MAX_SAFE_INTEGER / 1024, "used"), short(i.hold, 60, "hold");
          const out = work(s, ctx.now, asDebt === true, (w) => (roll(w), items.map((i) => finish(w, i.hold, "settled", i.used))));
          for (const b of new Set(items.map((i) => bucketIn(i.hold)))) tidy(s, b);
          return out;
        }),

        /** The call was certainly not made. By hold, or by token if the answer to `reserve` was lost. Safe to repeat. */
        release: exclusive((s, { items }: { items: ({ hold: string } | { token: string })[] }, ctx): Close[] => {
          const out = work(s, ctx.now, true, (w) => (roll(w), batch(items).flatMap((i): Close[] => {
            const ids = "hold" in i ? [short(i.hold, 60, "hold")] : s.holds.at(bucketOf(short(i.token, 100, "token"))).peek().filter((h) => h.token === i.token && !receipt(s, h.id)).map((h) => h.id);
            return ids.length ? ids.map((id) => finish(w, id, "released", 0)) : [{ status: "unknown_hold" }];
          })));
          for (const i of items) tidy(s, "hold" in i ? bucketIn(i.hold) : bucketOf(i.token));
          return out;
        }),

        /** Add money, once per `ref` (an invoice or payment id), for ever. */
        topUp: exclusive((s, { ref, amount }: { ref: string; amount: number }, ctx) => {
          short(ref, 200, "ref");
          whole(amount, 1, Number.MAX_SAFE_INTEGER / 1024, "amount");
          const had = s.refs.get(ref);
          if (had !== undefined && had !== amount) refuse("bad_request", `${ref} was used for another amount`);
          if (had === undefined) {
            s.refs.set(ref, amount);
            work(s, ctx.now, true, (w) => mint(w, `topup-${ref}`, amount));
          }
          return { added: had === undefined };
        }),

        /** Refill if a period is over, and close expired holds. Called by whoever finds that it is time; needs no cron. */
        tend: exclusive((s, _: {}, ctx) => {
          return work(s, ctx.now, true, (w) => ({ refilled: roll(w), expired: sweep(w) }));
        }),

        /** Entries after `after` in order, for an exporter. */
        page: exclusive((s, { after, limit }: { after: number; limit: number }) => {
          const all = [...s.entries.entries()].map(([, e]) => e as Entry).filter((e) => e.seq > after).sort((a, b) => a.seq - b.seq);
          return { entries: all.slice(0, Math.min(limit, 1000)), more: all.length > limit, books: { ...s.books.value() } };
        }),

        /** The exporter has stored everything up to `through`. Young entries stay, since a settle may be repeated. */
        forget: exclusive((s, { through }: { through: number }, ctx) => {
          for (const [bucket] of s.holds.peekEntries()) tidy(s, bucket);
          const recorded = new Set<string>();
          for (const [, holds] of s.holds.peekEntries()) for (const h of holds.peek()) recorded.add(h.id);
          let n = 0;
          for (const [k, e] of [...s.entries.entries()]) {
            // Without its receipt, a hold that is still on record would look open again.
            if (e.seq > through || e.closedAt > ctx.now - KEEP_RECEIPTS_MS || recorded.has(k)) continue;
            s.entries.delete(k);
            n++;
          }
          return { forgotten: n };
        }),

        /** From the nearest copy, so it may lag. `due`: somebody should call `tend`. */
        status: read((s, _: {}, ctx) => {
          const b = s.books.peek();
          const { onExpire, refill, limit } = s.terms.peek();
          let held = 0, open = 0, expired = 0;
          for (const [, holds] of s.holds.peekEntries())
            for (const h of holds.peek()) {
              if (s.entries.peek(h.id)) continue;
              held += h.amount;
              open++;
              if (h.expiresAt <= ctx.now) expired++;
            }
          const over = refill !== null && ctx.now >= s.period.peek().endsAt;
          return {
            free: b.debt > 0 ? 0 : s.free.peek(), held, openHolds: open, charged: b.charged, minted: b.minted, debt: b.debt, limit,
            ...(refill && { periodEndsAt: s.period.peek().endsAt }),
            expiredHolds: expired + b.expired, due: over || (expired > 0 && onExpire === "refund"), stalenessMs: ctx.stalenessMs,
          };
        }),
      };
    },
    summary: (s) => ({ free: s.free.peek(), charged: s.books.peek().charged, debt: s.books.peek().debt }),
  });
}

/** Micro-dollars, for calls of around half a cent. */
export const Allowance = defineAllowance("Allowance");
