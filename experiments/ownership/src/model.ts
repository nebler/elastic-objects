/**
 * The reference: a venue as a few lines of sequential code.
 *
 * With `trace` the state names every decision ever made about a seat, and every
 * transfer of a block. `check` runs them, seat by seat, on the sequential
 * venue. It holds for the final state, and for what any one node knows at any
 * moment. `checkAnswers` compares what the callers were told, in real time.
 */
import { type Ev, FREE, HELD, type Move, SOLD, type State } from "./slots.js";
import { type Venue, blockOf } from "./venue.js";

export interface Told {
  op: "hold" | "holdSeats" | "pay" | "cancel";
  h: string;
  t0: number;
  t1: number;
  /** ok, none, taken, expired, or failed. */
  kind: string;
  ran?: "no" | "unknown";
  seats: number[];
  seat?: number;
  rev?: number;
}

export interface Checked {
  free: number;
  held: number;
  sold: number;
  expired: number;
  events: Map<number, Ev[]>;
}

export function check(v: Venue, s: State, now: number, problem: (what: string) => void): Checked {
  const moves = new Map<number, Move[]>();
  const events = new Map<number, Ev[]>();
  for (const k in s.trace) {
    const [a, n] = k.replace("b", "").split(":").map(Number) as [number, number];
    const into = (k[0] === "b" ? moves : events) as Map<number, unknown[]>;
    if (!into.has(a)) into.set(a, []);
    into.get(a)![n] = s.trace[k];
  }
  // A block has one owner after the other, each named by the one before.
  for (const [b, list] of moves) {
    let owner = "";
    for (let e = 1; e < list.length; e++) {
      const m = list[e];
      if (!m) problem(`block ${b}: transfer ${e} is missing`);
      else if (m.from !== owner) problem(`block ${b}: ${m.from || "the leader"} gave it away in epoch ${e}, but ${owner || "the leader"} owned it`);
      owner = m?.to ?? owner;
    }
    const o = s.rows[b]?.o;
    if (!o || o[0] !== list.length - 1 || o[1] !== owner) problem(`block ${b}: its owner is ${o}, and the transfers say ${list.length - 1},${owner}`);
  }
  const out: Checked = { free: 0, held: 0, sold: 0, expired: 0, events };
  const pays = new Map<string, number>();
  const holds = new Map<string, number>();
  for (let i = 0; i < v.seats; i++) {
    const list = events.get(i) ?? [];
    let st = FREE, holder = "", until = 0, epoch = 0, T = 0;
    for (let rev = 1; rev < list.length; rev++) {
      const e = list[rev];
      const bad = (why: string) => problem(`seat ${i} rev ${rev} (${e?.kind} ${e?.h}): ${why}`);
      if (!e) {
        bad("this decision is missing");
        continue;
      }
      const owner = e.epoch === 0 ? "" : moves.get(blockOf(v, i))?.[e.epoch]?.to;
      if (owner !== e.by) bad(`decided by ${e.by || "the leader"} in epoch ${e.epoch}, which belongs to ${owner || "the leader"}`);
      if (e.epoch < epoch) bad(`epoch ${e.epoch} after ${epoch}`);
      if (e.T < T) bad("decided before the decision it follows");
      [epoch, T] = [e.epoch, e.T];
      if (e.kind === "hold") {
        if (st !== FREE) bad(`the seat was ${st === SOLD ? "sold" : "held"} by ${holder}`);
        [st, holder, until] = [HELD, e.h, e.until];
        holds.set(e.h, (holds.get(e.h) ?? 0) + 1);
        continue;
      }
      if (st !== HELD || holder !== e.h) bad(`there was no such hold (status ${st}, by ${holder})`);
      if (e.kind === "pay" && e.t >= until) bad(`paid ${e.t - until} ms after the hold was over`);
      if (e.kind === "expire" && e.t < until) bad("ended before its time");
      if (e.kind === "expire") out.expired++;
      if (e.kind === "pay") pays.set(e.h, (pays.get(e.h) ?? 0) + 1);
      st = e.kind === "pay" ? SOLD : FREE;
    }
    const x = s.rows[blockOf(v, i)]?.s[i];
    if ((x?.[0] ?? 0) !== Math.max(0, list.length - 1) || (x?.[1] ?? FREE) !== st) problem(`seat ${i}: the state says ${x}, the decisions say rev ${list.length - 1}, status ${st}`);
    if (st === SOLD) out.sold++;
    else if (st === HELD && until > now) out.held++;
    else out.free++;
  }
  return out;
}

/** `slack`: how far true time and the order of messages may differ (0). */
export function checkAnswers(told: Told[], c: Checked, problem: (what: string) => void): void {
  const sent = new Map<string, Told[]>();
  for (const x of told) sent.set(x.h, [...(sent.get(x.h) ?? []), x]);
  const by = new Map<string, { seat: number; e: Ev }[]>();
  for (const [seat, list] of c.events) for (const e of list) if (e) by.set(e.h, [...(by.get(e.h) ?? []), { seat, e }]);
  for (const [h, list] of by) {
    const calls = sent.get(h) ?? [];
    for (const { seat, e } of list) {
      const op = e.kind === "pay" ? ["pay"] : e.kind === "cancel" ? ["cancel"] : e.kind === "hold" ? ["hold", "holdSeats"] : null;
      if (op && !calls.some((x) => op.includes(x.op) && x.t0 <= e.T)) problem(`seat ${seat}: ${e.kind} by ${h}, and nobody had asked for it`);
    }
  }
  for (const x of told) {
    const mine = by.get(x.h) ?? [];
    const did = (kind: string, seat: number) => mine.find((m) => m.e.kind === kind && m.seat === seat)?.e;
    const bad = (why: string) => problem(`${x.op} ${x.h} was told ${x.kind}: ${why}`);
    if (x.kind === "ok" && x.op !== "cancel") {
      for (const i of x.seats) {
        const e = did(x.op === "pay" ? "pay" : "hold", i);
        if (!e) bad(`seat ${i} has no such decision`);
        else if (e.T > x.t1) bad(`seat ${i} was decided after the answer`);
      }
    }
    if (x.kind === "ok" && x.op === "cancel") for (const i of x.seats) if (did("pay", i)) bad(`seat ${i} was paid`);
    if (x.kind === "expired") for (const i of x.seats) if (did("pay", i)) bad(`seat ${i} was paid all the same`);
    if (x.kind === "failed" && x.ran === "no" && x.op !== "pay" && x.op !== "cancel" && mine.some((m) => m.e.kind === "hold")) bad("it did hold a seat");
    if (x.kind === "taken") {
      const list = c.events.get(x.seat!)!;
      const [e, next] = [list?.[x.rev!], list?.[x.rev! + 1]];
      if (!e || (e.kind !== "hold" && e.kind !== "pay")) bad(`seat ${x.seat} was free in revision ${x.rev}`);
      else if (e.T > x.t1 || (next && next.T < x.t0)) bad(`seat ${x.seat} was taken at another time`);
    }
  }
}
