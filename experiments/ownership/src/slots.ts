/**
 * `slots`: a field of things that are NOT interchangeable, as a definition for
 * the unmodified runtime (it implements `ElasticDef`, what `defineElastic`
 * compiles to).
 *
 * Every block of seats has exactly one owner: a copy, or the leader (""). Only
 * the owner changes the seats of a block, and only the owner names the next
 * owner. So each seat has one writer at a time, and a register with a plain
 * revision number is enough to join copies:
 *
 *   rows[block] = { o: [epoch, owner], s: { seat: [rev, status, hold, until] },
 *                   d: [rev, { hold: when it ended }] }
 *
 * A transfer is state, not a message. The old owner writes [epoch + 1, new
 * owner] and from that moment decides nothing about the block. Its answer
 * carries the block with all its seats, and the new owner absorbs it. If the
 * answer is lost, the same write arrives by gossip. If it arrives twice,
 * nothing changes. There is nothing to put back.
 *
 * `d` lists the holds that ended without payment. An old "hold" message that
 * arrives now must not start such a hold again: its buyer may have been told
 * "expired". The list belongs to the block, so it travels with it.
 *
 * All methods here are one class of method: run where the block is owned.
 */
import type { ElasticDef } from "../../../runtime/src/core/define.js";
import { names } from "../../../runtime/src/core/node.js";
import { type Venue, blockOf, blocksIn, sectionOf } from "./venue.js";

export const FREE = 0, HELD = 1, SOLD = 2;
/** [revision, status, hold id, held until (clock of the node that decided)] */
export type Seat = readonly [rev: number, st: number, hold: string, until: number];
export type Own = readonly [epoch: number, owner: string];
export interface Block {
  o: Own;
  s: Record<string, Seat>;
  d?: Ended;
}
export type Ended = readonly [rev: number, holds: Readonly<Record<string, number>>];
export type Kind = "hold" | "pay" | "expire" | "cancel" | "touch";
/** One decision about one seat, for the reference model. `T` is true time, which no node can see. */
export interface Ev {
  kind: Kind;
  h: string;
  t: number;
  T: number;
  until: number;
  by: string;
  epoch: number;
}
export interface Move {
  from: string;
  to: string;
  T: number;
}
export interface State {
  rows: Record<string, Block>;
  /** Only with `trace`: "seat:rev" -> decision, and "b<block>:<epoch>" -> move. */
  trace: Record<string, Ev | Move>;
}

/** Deliberate mistakes, to see whether the checker notices. */
export type Mutant = "giver-forgets" | "bare-grant" | "silent-expiry" | "late-pay" | "newest-write-wins" | "take-back" | "hold-twice";

export interface SlotsOptions {
  venue: Venue;
  /** "exclusive": every method runs on the leader. "owner": where the block is owned. */
  cls: "exclusive" | "owner";
  trace?: boolean;
  trueNow?: () => number;
  onEvent?: (seat: number, e: Ev) => void;
  onMove?: (block: number, m: Move) => void;
  onConflict?: (what: string) => void;
  /** The blocks that an object has, by its id. Default: all. */
  universe?: (id: string) => ReadonlySet<number> | null;
  /** How long an ended hold is remembered: longer than any message can be under way. Default: twice the runtime's `opTimeoutMs`. */
  keepMs?: number;
  mutant?: Mutant;
}

const NOBODY: Own = [0, ""];
const UNTOUCHED: Seat = [0, FREE, "", 0];

// ---- answers -------------------------------------------------------------------

export type Where = Record<string, Own>;
export type Answer =
  | { ok: true; seats: number[]; left: number }
  /** Not enough here. `ask`: owners and how many seats they seem to have. `open`: blocks not sold out for good. */
  | { short: true; gone: boolean; ask: [string, number][]; open: number[]; mine: number[] }
  | { taken: true; seat: number; rev: number }
  | { expired: true }
  /** Somebody else owns these blocks, as far as this node knows. */
  | { elsewhere: Where };
export type Given = { rows: Record<string, Block>; trace: State["trace"] } | { none: true; covered: number[]; else: Where } | { elsewhere: Where };

// ---- one run -------------------------------------------------------------------

/** Reads the state and collects a delta. */
class Run {
  readonly delta: State = { rows: {}, trace: {} };
  dirty = false;
  constructor(
    private o: SlotsOptions,
    private state: State,
    readonly me: string,
    readonly now: number,
  ) {}

  own(b: number): Own {
    return this.delta.rows[b]?.o ?? this.state.rows[b]?.o ?? NOBODY;
  }
  mine(b: number): boolean {
    return this.own(b)[1] === this.me;
  }
  seat(i: number): Seat {
    const b = blockOf(this.o.venue, i);
    return this.delta.rows[b]?.s[i] ?? this.state.rows[b]?.s[i] ?? UNTOUCHED;
  }
  usable(i: number): boolean {
    const x = this.seat(i);
    return x[1] === FREE || (x[1] === HELD && x[3] <= this.now);
  }
  private draft(b: number): Block {
    this.dirty = true;
    return (this.delta.rows[b] ??= { o: this.own(b), s: {} });
  }
  step(i: number, kind: Kind, h: string, until: number) {
    const b = blockOf(this.o.venue, i);
    const rev = this.seat(i)[0] + 1;
    const st = kind === "hold" ? HELD : kind === "pay" ? SOLD : FREE;
    const d = this.draft(b);
    d.s[i] = [rev, st, h, until];
    if (kind === "expire" || kind === "cancel") {
      const [n, old] = this.state.rows[b]?.d ?? [0, {}];
      const holds: Record<string, number> = { ...d.d?.[1], [h]: this.now };
      for (const x in old) if (old[x]! > this.now - (this.o.keepMs ?? 20_000)) holds[x] ??= old[x]!;
      d.d = [n + 1, holds];
    }
    const e: Ev = { kind, h, t: this.now, T: this.o.trueNow?.() ?? this.now, until, by: this.me, epoch: d.o[0] };
    if (this.o.trace) this.delta.trace[`${i}:${rev}`] = e;
    this.o.onEvent?.(i, e);
  }
  /** This hold was here, and is over. */
  ended(b: number, h: string): boolean {
    if (this.o.mutant === "hold-twice") return false;
    const d = this.delta.rows[b]?.d ?? this.state.rows[b]?.d;
    return d !== undefined && Object.hasOwn(d[1], h);
  }
  /** A hold that is over is ended in writing before anybody is told, or the seat is used again. */
  hold(i: number, h: string, until: number) {
    const x = this.seat(i);
    if (x[1] === HELD) this.step(i, "expire", x[2], x[3]);
    this.step(i, "hold", h, until);
  }
  /** For the model only: everything that was decided about a block. */
  history(b: number, out: State["trace"]) {
    for (const k in this.state.trace) if (k[0] === "b" ? k.startsWith(`b${b}:`) : blockOf(this.o.venue, parseInt(k)) === b) out[k] = this.state.trace[k]!;
  }
  /** Name the next owner, and pack the block for it. */
  give(b: number, to: string, out: { rows: Record<string, Block>; trace: State["trace"] }) {
    const next: Own = [this.own(b)[0] + 1, to];
    const s = { ...this.state.rows[b]?.s, ...this.delta.rows[b]?.s };
    const move: Move = { from: this.me, to, T: this.o.trueNow?.() ?? this.now };
    const d = this.delta.rows[b]?.d ?? this.state.rows[b]?.d;
    out.rows[b] = { o: next, s: this.o.mutant === "bare-grant" ? {} : s, ...(d && { d }) };
    if (this.o.trace) {
      if (this.o.mutant !== "bare-grant") this.history(b, out.trace);
      out.trace[`b${b}:${next[0]}`] = move;
    }
    this.o.onMove?.(b, move);
    if (this.o.mutant === "giver-forgets") return;
    this.draft(b).o = next;
    if (this.o.trace) this.delta.trace[`b${b}:${next[0]}`] = move;
  }
}

// ---- free seats of a block, remembered until the block changes ------------------

interface Sum {
  free: number;
  /** Longest run of neighbours that are free, and that are not sold. */
  run: number;
  unsold: number;
  /** When a hold ends, and this is out of date. */
  until: number;
}
const sums = new WeakMap<object, Sum>();

export function summary(v: Venue, block: Block | undefined, b: number, now: number): Sum {
  if (!block) return { free: v.perBlock, run: v.perBlock, unsold: v.perBlock, until: Infinity };
  const had = sums.get(block);
  if (had && now < had.until && now >= had.until - 1e12) return had;
  const out: Sum = { free: 0, run: 0, unsold: 0, until: Infinity };
  let [run, unsold] = [0, 0];
  for (let i = b * v.perBlock; i < (b + 1) * v.perBlock; i++) {
    const x = block.s[i];
    const held = x !== undefined && x[1] === HELD && x[3] > now;
    if (held) out.until = Math.min(out.until, x[3]);
    unsold = x?.[1] === SOLD ? 0 : unsold + 1;
    run = held || x?.[1] === SOLD ? 0 : run + 1;
    if (run) out.free++;
    out.run = Math.max(out.run, run);
    out.unsold = Math.max(out.unsold, unsold);
  }
  sums.set(block, out);
  return out;
}

const sameHolds = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

// ---- the definition --------------------------------------------------------------

export function slots(o: SlotsOptions): ElasticDef<State> {
  const { venue: v } = o;
  const conflict = (what: string) => o.onConflict?.(what);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  const join = (into: State, from: State): State => {
    for (const b in from.rows) {
      const f = from.rows[b]!;
      const had = into.rows[b];
      if (!had) {
        into.rows[b] = { o: f.o, s: { ...f.s }, ...(f.d && { d: f.d }) };
        continue;
      }
      sums.delete(had);
      if (f.o[0] === had.o[0] && f.o[1] !== had.o[1]) conflict(`block ${b} has two owners in epoch ${f.o[0]}: ${f.o[1]}, ${had.o[1]}`);
      if (f.o[0] > had.o[0]) had.o = f.o;
      if (f.d && had.d && f.d[0] === had.d[0] && !sameHolds(f.d[1], had.d[1])) conflict(`block ${b} has two lists of ended holds in revision ${f.d[0]}`);
      if (f.d && !(had.d && had.d[0] >= f.d[0])) had.d = f.d;
      for (const i in f.s) {
        const [x, y] = [had.s[i], f.s[i]!];
        if (x && x[0] === y[0] && !same(x, y)) conflict(`seat ${i} has two values in revision ${x[0]}: ${x}, ${y}`);
        if (!x || (o.mutant === "newest-write-wins" ? !same(x, y) : y[0] > x[0])) had.s[i] = y;
      }
    }
    for (const k in from.trace) {
      const [x, y] = [into.trace[k], from.trace[k]!];
      if (x && !same(x, y)) conflict(`two decisions at ${k}: ${JSON.stringify(x)}, ${JSON.stringify(y)}`);
      into.trace[k] = x ?? y;
    }
    return into;
  };

  const has = (id: string | undefined) => {
    const u = o.universe?.(id ?? "");
    return u ? (b: number) => u.has(b) : () => true;
  };

  const methods: Record<string, (r: Run, s: State, a: any, id?: string) => unknown> = {
    /** Best available: `n` neighbours in one block that this node owns. */
    hold(r, s, a: { h: string; section: number | null; n: number; ms: number; low?: number }, id): Answer {
      const inside = has(id);
      let seats: number[] | null = null;
      let left = 0;
      const all = blocksIn(v, a.section).filter(inside);
      for (const b of all) {
        if (!r.mine(b)) continue;
        const sum = summary(v, s.rows[b], b, r.now);
        if (!seats && sum.run >= a.n && !r.ended(b, a.h)) {
          for (let i = b * v.perBlock, run = 0; i < (b + 1) * v.perBlock; i++) {
            run = r.usable(i) ? run + 1 : 0;
            if (run < a.n) continue;
            seats = Array.from({ length: a.n }, (_, k) => i - a.n + 1 + k);
            break;
          }
        }
        left += sum.free;
        if (seats && left - a.n >= (a.low ?? 0)) break;
      }
      if (seats) {
        for (const i of seats) r.hold(i, a.h, r.now + a.ms);
        return { ok: true, seats, left: left - a.n };
      }
      const ask = new Map<string, number>();
      const open: number[] = [], mine: number[] = [];
      for (const b of all) {
        if (summary(v, s.rows[b], b, r.now).unsold < a.n) continue; // sold is for ever
        open.push(b);
        if (r.mine(b)) mine.push(b);
        else ask.set(r.own(b)[1], (ask.get(r.own(b)[1]) ?? 0) + (summary(v, s.rows[b], b, r.now).run >= a.n ? summary(v, s.rows[b], b, r.now).free : 0));
      }
      return { short: true, gone: open.length === 0, ask: [...ask].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)), open, mine };
    },

    /** These seats and no others. */
    holdSeats(r, _s, a: { h: string; seats: number[]; ms: number }): Answer {
      const away = elsewhere(r, a.seats);
      if (away) return away;
      if (a.seats.every((i) => r.seat(i)[1] === HELD && r.seat(i)[2] === a.h && r.seat(i)[3] > r.now)) return { ok: true, seats: a.seats, left: 0 };
      if (a.seats.some((i) => r.ended(blockOf(v, i), a.h))) return { expired: true };
      const taken = a.seats.find((i) => !r.usable(i));
      if (taken !== undefined) return { taken: true, seat: taken, rev: r.seat(taken)[0] };
      for (const i of a.seats) r.hold(i, a.h, r.now + a.ms);
      return { ok: true, seats: a.seats, left: 0 };
    },

    pay(r, _s, a: { h: string; seats: number[] }): Answer {
      const away = elsewhere(r, a.seats);
      if (away) return away;
      const all = a.seats.map((i) => r.seat(i));
      const ours = all.every((x) => x[2] === a.h);
      if (ours && all.every((x) => x[1] === SOLD)) return { ok: true, seats: a.seats, left: 0 };
      if (ours && all.every((x) => x[1] === HELD && (x[3] > r.now || o.mutant === "late-pay"))) {
        for (const i of a.seats) r.step(i, "pay", a.h, 0);
        return { ok: true, seats: a.seats, left: 0 };
      }
      // Once somebody was told "expired" it must stay so, on any clock.
      if (o.mutant !== "silent-expiry") a.seats.forEach((i, k) => all[k]![1] === HELD && all[k]![2] === a.h && r.step(i, "expire", a.h, all[k]![3]));
      return { expired: true };
    },

    cancel(r, _s, a: { h: string; seats: number[] }): Answer {
      const away = elsewhere(r, a.seats);
      if (away) return away;
      for (const i of a.seats) {
        const x = r.seat(i);
        if (x[1] === HELD && x[2] === a.h) r.step(i, x[3] > r.now ? "cancel" : "expire", a.h, x[3]);
      }
      return { ok: true, seats: a.seats, left: 0 };
    },

    /** Any exclusive method on one row of a table: read it, decide, write it. */
    touch(r, _s, a: { h: string; seats: number[] }): Answer {
      const away = elsewhere(r, a.seats);
      if (away) return away;
      for (const i of a.seats) r.step(i, "touch", a.h, 0);
      return { ok: true, seats: a.seats, left: 0 };
    },

    /** Another node is short: give it blocks with `n` free neighbours, about `want` seats, at most half of what is here. */
    give(r, s, a: { to: string; section: number | null; n: number; want: number }, id): Given {
      const inside = has(id);
      const all = blocksIn(v, a.section).filter(inside);
      const mine = all.filter((b) => r.mine(b));
      const good = mine.filter((b) => summary(v, s.rows[b], b, r.now).run >= a.n);
      if (!good.length) {
        const away: Where = {};
        for (const b of all) if (!r.mine(b) && summary(v, s.rows[b], b, r.now).unsold >= a.n) away[b] = r.own(b);
        return { none: true, covered: mine, else: away };
      }
      const free = (b: number) => summary(v, s.rows[b], b, r.now).free;
      const total = good.reduce((x, b) => x + free(b), 0);
      const most = Math.min(a.want, Math.ceil(total / 2));
      // The leader has no buyers of its own and gives the best blocks first. A copy keeps its best.
      if (r.me !== "") good.reverse();
      const out: Given = { rows: {}, trace: {} };
      let got = 0;
      for (const b of good) {
        if (got > 0 && got + free(b) > most) break;
        got += free(b);
        r.give(b, a.to, out);
      }
      return out;
    },

    /** Another node must decide about this very block. */
    yield(r, s, a: { to: string; block: number }): Given {
      const own = r.own(a.block);
      const out: Given = { rows: {}, trace: {} };
      if (own[1] === a.to) {
        // It was given before, and the answer lost.
        const x = s.rows[a.block];
        out.rows[a.block] = { ...x, o: own, s: { ...x?.s } };
        if (o.trace) r.history(a.block, out.trace);
      }
      else if (!r.mine(a.block)) return { elsewhere: { [a.block]: own } };
      else r.give(a.block, a.to, out);
      return out;
    },

    /** The new owner takes in what it was given. Joining is all there is to it. */
    absorb(r, _s, a: { rows: Record<string, Block>; trace: State["trace"] }) {
      Object.assign(r.delta, a);
      r.dirty = true;
      return null;
    },

    /** Only for the mutant "take-back": the giver saw no answer and assumes that the block is still its own. */
    takeBack(r, _s, a: { rows: Record<string, Block> }) {
      for (const b in a.rows) if (r.own(+b)[1] !== r.me) (r.delta.rows[b] = { o: [r.own(+b)[0] + 1, r.me], s: {} }), (r.dirty = true);
      return null;
    },
  };

  function elsewhere(r: Run, seats: number[]): { elsewhere: Where } | null {
    const where: Where = {};
    let away = false;
    for (const i of seats) {
      const b = blockOf(v, i);
      where[b] = r.own(b);
      if (!r.mine(b)) away = true;
    }
    return away ? { elsewhere: where } : null;
  }

  return {
    name: "Venue",
    pools: {},
    fresh: new Set(),
    state: () => ({ rows: {}, trace: {} }),
    init: () => undefined,
    join,
    classOf: (op) => (op === "look" ? "read" : !Object.hasOwn(methods, op) ? undefined : o.cls === "exclusive" ? "exclusive" : "merge"),
    read: (_op, s, a: { block: number }) => s.rows[a.block]?.o ?? NOBODY,
    write(op, s, args, ctx) {
      // "" is whoever is the leader now: the role moves with the state.
      const me = names.parse(ctx.replica).role === "leader" ? "" : ctx.replica;
      const r = new Run(o, s, me, ctx.now);
      const result = methods[op]!(r, s, args, ctx.id);
      return { result, delta: r.dirty ? r.delta : undefined };
    },
    /** A finished copy can decide nothing more, and the leader has all it wrote: its blocks go back to the leader. */
    compact(s, finished) {
      let removed = 0;
      const rows: State["rows"] = {};
      const trace = { ...s.trace };
      for (const b in s.rows) {
        const x = s.rows[b]!;
        if (x.o[1] !== "" && finished(x.o[1])) {
          rows[b] = { ...x, o: [x.o[0] + 1, ""] };
          if (o.trace) trace[`b${b}:${x.o[0] + 1}`] = { from: x.o[1], to: "", T: o.trueNow?.() ?? 0 };
          removed++;
        } else rows[b] = x;
      }
      return { state: { rows, trace }, entries: 1, removed };
    },
  };
}

export { sectionOf };
