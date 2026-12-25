/**
 * Conformance: runs the real TypeScript `Copy` and `Leader` in the simulator,
 * with lost messages, retiring copies and moving leaders, records what they do
 * to units, and lets the Blood model (oracle.wasm) judge every step.
 *
 * Run it with ./conform.sh. It changes nothing in runtime/: it wraps methods
 * of the two classes while a test runs, and reads their private fields.
 */
import { readFileSync } from "node:fs";
import { Copy as CopyClass } from "../../runtime/src/core/copy.js";
import { Leader as LeaderClass } from "../../runtime/src/core/leader.js";
import { SimWorld } from "../../runtime/src/core/sim.js";
import { TicketSale } from "../../runtime/examples/ticket-sale.js";

declare const describe: any, it: any, expect: any; // vitest --globals

const Copy = CopyClass as any;
const Leader = LeaderClass as any;
const SEEDS = Number(process.env.SEEDS ?? 20);
const UNITS = 60; // a set of units is one 64-bit word
const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const SKIP = 2n ** 64n - 1n;
const CODES = ["ok", "a step the protocol does not allow", "the pools differ", "the shares differ", "the sequence numbers differ", "the return queues differ", "a unit is in two places", "a unit is lost", "malformed trace"];

type Range = [number, number];
const mask = (rs: Range[] = []) => {
  let m = 0n;
  for (const [lo, hi] of rs) for (let t = lo; t < hi; t++) m |= 1n << BigInt(t);
  return m;
};

// ── the oracle ───────────────────────────────────────────────────────────────

const module_ = new WebAssembly.Module(readFileSync(new URL("./oracle.wasm", import.meta.url)));

function judge(trace: bigint[]) {
  const e = new WebAssembly.Instance(module_, {}).exports as any;
  e.__wasm_call_ctors?.();
  const alloc = (words: number) => {
    const p = e.blood_alloc(words * 8, 16) >>> 0;
    if (!p) throw new Error("oracle: out of memory");
    return p;
  };
  const p = alloc(trace.length);
  const out = alloc(6);
  new BigUint64Array(e.memory.buffer, p, trace.length).set(trace);
  const code = Number(e.eo_check((1n << BigInt(UNITS)) - 1n, p, trace.length, out, 6));
  const [event, pool, share, borrowSeq, returnSeq, returning] = new BigUint64Array(e.memory.buffer, out, 6);
  return { code, why: CODES[code], event: Number(event), model: { pool, share, borrowSeq, returnSeq, returning } };
}

// ── the recorder ─────────────────────────────────────────────────────────────

/** What the trace has told the oracle about one copy. */
interface Seen { id: number; borrowSeq: number; returning: Map<number, bigint> }

class Recorder {
  trace: bigint[] = [];
  /** The same, to read. */
  log: string[] = [];
  counts: Record<string, number> = {};
  private seen = new Map<string, Seen>();
  private grants = new Map<string, { seq: number; units: bigint }>();

  constructor(private w: SimWorld) {}

  leader(): any {
    let best: any = null;
    for (const n of this.w.nodes.values() as Iterable<any>) if (n instanceof Leader && (n as any).active && !(n as any).retired && !(n as any).movedTo && (!best || (n as any).gen > best.gen)) best = n;
    return best;
  }

  private copy(name: string): Seen {
    let s = this.seen.get(name);
    if (!s) this.seen.set(name, (s = { id: this.seen.size, borrowSeq: 0, returning: new Map() }));
    return s;
  }

  /** `polled`: noticed after the fact, so the pool may have moved on. */
  add(op: number, what: string, name: string, a: bigint, b: number, list: [number, bigint][] = [], polled = false) {
    const s = this.copy(name);
    const c = this.w.nodes.get(name) as any;
    const own = c instanceof Copy ? (c as any) : null;
    this.trace.push(BigInt(op), BigInt(s.id), a, BigInt(b), BigInt(list.length), ...list.flatMap(([q, u]) => [BigInt(q), u]));
    const returning = own ? own.returning.reduce((m: bigint, r: any) => m | mask(r.ranges.stock), 0n) : 0n;
    this.trace.push(polled ? SKIP : mask(this.leader()?.pool().ranges), own ? mask(own.share().ranges) : 0n, BigInt(own?.borrowSeq ?? 0), BigInt(own?.returnSeq ?? 0), returning);
    this.log.push(`${what} ${name.split("/").slice(-2).join("/")} units=${a.toString(16)} seq=${b} ${list.map(([q, u]) => `${q}:${u.toString(16)}`).join(" ")}`);
    this.counts[what] = (this.counts[what] ?? 0) + 1;
  }

  /**
   * Grants, arrived loans and acknowledgements happen inside longer methods.
   * They are noticed here, before the next step of any node is recorded.
   */
  poll() {
    const l = this.leader();
    for (const [name, g] of l?.grants ?? []) {
      if ((this.grants.get(name)?.seq ?? 0) >= g.seq) continue;
      const units = mask(g.ranges.stock);
      this.grants.set(name, { seq: g.seq, units });
      this.partial(6, "grant", name, units, g.seq);
    }
    for (const [name, c] of this.w.nodes as Map<string, any>) {
      if (!(c instanceof Copy)) continue;
      const s = this.copy(name);
      if ((c as any).borrowSeq > s.borrowSeq) {
        s.borrowSeq = (c as any).borrowSeq;
        this.partial(7, "adopt", name, this.grants.get(name)?.units ?? 0n, s.borrowSeq);
      }
      const now = new Set((c as any).returning.map((r: any) => r.seq));
      const settled = [...s.returning].filter(([q]) => !now.has(q));
      if (settled.length) {
        for (const [q] of settled) s.returning.delete(q);
        this.partial(5, "acknowledge", name, 0n, 0, settled);
      }
    }
  }

  /** Steps noticed together cannot each show the state between them, so the oracle's own is compared at the next full step. */
  private partial(op: number, what: string, name: string, a: bigint, b: number, list: [number, bigint][] = []) {
    this.add(op, what, name, a, b, list, true);
    const at = this.trace.length;
    this.trace[at - 4] = this.trace[at - 3] = this.trace[at - 2] = this.trace[at - 1] = SKIP;
  }

  queued(name: string, seq: number, units: bigint) {
    this.copy(name).returning.set(seq, units);
  }
}

/** Wrap the methods that move units, for as long as `fn` runs. */
async function recorded(w: SimWorld, rec: Recorder, fn: () => Promise<void>) {
  const undo: (() => void)[] = [];
  const wrap = (proto: any, name: string, make: (old: any) => any) => {
    const old = proto[name];
    proto[name] = make(old);
    undo.push(() => (proto[name] = old));
  };
  wrap(Copy.prototype, "settle", (old) => function (this: any, till: any, req: any) {
    rec.poll();
    const before = mask(this.share().ranges);
    old.call(this, till, req);
    const sold = before & ~mask(this.share().ranges);
    if (till.taken.size) rec.add(2, "sell", this.name, sold, 0);
  });
  wrap(Copy.prototype, "queueReturn", (old) => function (this: any, ranges: any) {
    rec.poll();
    const r = old.call(this, ranges);
    if (r) {
      const units = mask(r.ranges.stock);
      rec.queued(this.name, r.seq, units);
      rec.add(3, "return", this.name, units, r.seq);
    }
    return r;
  });
  wrap(Leader.prototype, "applyReturns", (old) => function (this: any, from: string, returns: any[], floor = 0) {
    rec.poll();
    const n = old.call(this, from, returns, floor);
    // While its successor takes over, what the old leader does to its pool counts for nothing.
    if (this === rec.leader() && !this.handoffTo) rec.add(4, "apply", from, BigInt(floor), 0, returns.map((r) => [r.seq, mask(r.ranges.stock)]));
    return n;
  });
  wrap(Leader.prototype, "forget", (old) => function (this: any, from: string, borrowSeq: number) {
    rec.poll();
    old.call(this, from, borrowSeq);
    rec.add(8, "forget", from, BigInt(borrowSeq), 0);
  });
  wrap(Leader.prototype, "settle", (old) => function (this: any, till: any, req: any) {
    rec.poll();
    const before = mask(this.pool().ranges);
    old.call(this, till, req);
    if (till.taken.size) rec.add(9, "leader sells", this.name, before & ~mask(this.pool().ranges), 0);
  });
  try {
    await fn();
    rec.poll();
  } finally {
    for (const f of undo) f();
  }
}

async function sale(seed: number, loss = 0.15) {
  const w: SimWorld = new SimWorld(TicketSale.core, {
    seed,
    config: { retireAfterMs: 1500 },
    fault: ({ method }) => (["gossip", "borrow", "release"].includes(method) && w.rand() < loss ? (w.rand() < 0.5 ? "request" : "reply") : null),
  });
  const rec = new Recorder(w);
  const tickets: number[] = [];
  await w.run(async () => {
    await w.client.reset({ tickets: UNITS });
    await recorded(w, rec, async () => {
      const calls: Promise<unknown>[] = [];
      const move = async () => {
        for (const r of ["eu", "asia"]) {
          await w.clock.sleep(1500);
          await w.client.moveLeader(r).catch(() => {});
        }
      };
      calls.push(move());
      // Busy regions change, so copies start, borrow, hand back and retire.
      for (let i = 0; i < 2400; i++) {
        const region = REGIONS[(Math.floor(i / 800) + (i % 3)) % 5]!;
        const buy = i % 30 === 0;
        calls.push(w.client.call(region, buy ? "buy" : "join", { userId: `u${i}` }).then((o: any) => {
          if (o.ok && buy && !o.value.soldOut) tickets.push(o.value.ticketId);
        }));
        await w.clock.sleep(-Math.log(1 - w.rand()) * 2.5);
      }
      await Promise.all(calls);
      await w.clock.sleep(6000);
    });
  });
  return { rec, tickets, verdict: judge(rec.trace) };
}

const explain = (r: { rec: Recorder; verdict: ReturnType<typeof judge> }) =>
  `${r.verdict.why} at event ${r.verdict.event}\n${r.rec.log.slice(Math.max(0, r.verdict.event - 8), r.verdict.event + 1).join("\n")}`;

describe("the TypeScript runtime against the Blood model", () => {
  it("does nothing to units that the model does not allow", async () => {
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = await sale(seed);
      expect(r.verdict.code, `seed ${seed}: ${explain(r)}`).toBe(0);
      for (const [k, n] of Object.entries(r.rec.counts)) total[k] = (total[k] ?? 0) + n;
    }
    console.log(`${SEEDS} seeds conform. Steps judged:`, JSON.stringify(total));
    for (const what of ["grant", "adopt", "sell", "return", "apply", "acknowledge", "forget"]) expect(total[what] ?? 0, what).toBeGreaterThan(0);
  });

  it("reads what it is given: any change to a recorded pool is rejected", async () => {
    const { rec, verdict } = await sale(1);
    expect(verdict.code).toBe(0);
    let at = 0;
    let checked = 0;
    while (at < rec.trace.length) {
      const pool = at + 5 + 2 * Number(rec.trace[at + 4]);
      if (rec.trace[pool] !== SKIP) {
        const bad = rec.trace.slice();
        bad[pool]! ^= 1n;
        expect(judge(bad).code, `event at word ${at}`).toBe(2);
        checked++;
      }
      at = pool + 5;
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("notices when returned units go back into the share (REVIEW.md, finding 1)", async () => {
    const old = Copy.prototype.gossipOnce;
    Copy.prototype.gossipOnce = async function (this: any, ...a: any[]) {
      const ok = await old.apply(this, a);
      if (!ok && this.returning.length) {
        for (const r of this.returning) this.share().addAll(r.ranges.stock ?? []);
        this.returning = [];
      }
      return ok;
    };
    try {
      let caught = 0;
      let first = "";
      let doubled = 0;
      for (let seed = 1; seed <= SEEDS; seed++) {
        const r = await sale(seed);
        if (new Set(r.tickets).size < r.tickets.length) doubled++;
        if (r.verdict.code) (caught++, (first ||= `seed ${seed}: ${explain(r)}`));
      }
      console.log(`Broken runtime: the oracle objects in ${caught} of ${SEEDS} seeds; a ticket was really sold twice in ${doubled}.\n${first}`);
      expect(caught).toBeGreaterThan(0);
    } finally {
      Copy.prototype.gossipOnce = old;
    }
  });
});
