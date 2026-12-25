/**
 * The controls. An `Obj` is one ordinary object: plain code (the atlas's
 * `Logic`), one writer, no merge, no escrow. Two things can be switched on:
 *
 *  - `move`: its single home goes to where most of the calls it serves come from.
 *  - `copies`: each region has read copies, which the writer feeds over a stream.
 *
 * State really is copied. A new home and a read copy each build their own
 * `Logic` from the operations that reached them, so a move that forgets a
 * write, or a copy that is behind, gives wrong answers that the judges see.
 *
 * A move follows the runtime's own leader handoff (runtime/src/core/leader.ts):
 * pre-copy while serving; close the gate; wait for the disk; send the tail; the
 * new home writes it down and answers; the old home then only forwards. It is
 * charged more than the simulator charges the elastic object: a start of the
 * new object, and time for the bytes.
 */
import type { Logic } from "../../atlas/src/rivals.js";
import { type Answer, Box, GOSSIP_CPU, HOME, REGIONS, type System, World, answer, latency } from "../../atlas/src/world.js";
import type { Load, Workload } from "../../atlas/src/workloads.js";
import type { Region } from "@rt/core/regions.js";

export interface MoveRule {
  /** Calls are counted with a weight that fades. It looks back over this much time ... */
  tauMs: number;
  /** ... or over this many calls, whichever is longer, so that a quiet object does not follow single callers. */
  calls: number;
  /** Move only if the mean round trip of recent callers falls by this fraction. */
  gain: number;
  /** ... and no sooner than this after the last move. */
  cooldownMs: number;
}
/** Chosen with `npm run tune`, on seeds that the bench does not use, and fixed before the first bench run. */
export const RULE: MoveRule = { tauMs: 2000, calls: 20, gain: 0.25, cooldownMs: 5000 };

export interface Options {
  move: MoveRule | null;
  /** Read copies per region. 0: every call goes to the writer. */
  copies: number;
  /** The stream: a write leaves for the copies at most this long after it is on disk. Like the runtime's gossip. */
  streamMs: number;
  /** An idle writer still says "nothing new" this often, so that a copy knows how old it is. */
  beatMs: number;
  /** A copy that has heard nothing for this long sends its reads to the writer. */
  staleMs: number;
  /** Creating the new home. Not part of the pause. */
  startMs: number;
  /** Extra time in the pause, for the sensitivity run. */
  extraPauseMs: number;
  bytesPerMs: number;
  /** For the tests: ways to be wrong. */
  lie?: "forgets the tail" | "two homes" | "stream stops";
}
export const DEFAULTS: Options = { move: null, copies: 0, streamMs: 50, beatMs: 1000, staleMs: 2000, startMs: 100, extraPauseMs: 0, bytesPerMs: 20_000 };
/** No compaction: each write so far is a record of 100 bytes. Written at the new home in pieces of 64 KB, one row each. */
const RECORD = 100;
const PIECE = 64_000;

interface Op {
  m: string;
  a: any;
  now: number;
  /** It changed something. */
  wrote: boolean;
}
const build = (make: () => Logic, log: readonly Op[]) => {
  const logic = make();
  for (const { m, a, now } of log) logic.apply(m, a, now);
  return logic;
};

/** One possible home. At most one is active. */
interface Home {
  region: Region;
  box: Box;
  active: boolean;
  /** Where it handed over to. */
  next: Home | null;
  logic: Logic;
  log: Op[];
  /** How much of the log is on disk, so that copies may see it. */
  safe: number;
  gate: Promise<void> | null;
  /** Recent calls by the caller's region, decayed. */
  seen: Record<Region, number>;
  seenAt: number;
  movedAt: number;
  moving: boolean;
  flushing: boolean;
}
interface ReadCopy {
  region: Region;
  box: Box;
  logic: Logic;
  length: number;
  /** Batches that overtook an earlier one. */
  early: Map<number, Op[]>;
  /** The writer's clock in the last message. */
  asOf: number;
  /** Writer's side: the first operation not sent yet. */
  sent: number;
}

export class Obj {
  readonly homes: Home[];
  readonly readers: ReadCopy[] = [];
  /** Where the router of each region believes the home is. */
  private known: Record<Region, Home>;
  readonly moves: { at: number; to: Region; pauseMs: number }[] = [];
  /** Age of each write when a copy applied it: how stale a copy can be. */
  worstLag = 0;

  constructor(
    private w: World,
    private make: () => Logic,
    /** The method that a copy may answer. */
    private read: string | undefined,
    /** Writes that never go to the disk still go to the copies (presence). */
    private memory: boolean,
    private o: Options,
  ) {
    const home = (region: Region): Home => ({ region, box: new Box(w, region), active: false, next: null, logic: make(), log: [], safe: 0, gate: null, seen: {}, seenAt: 0, movedAt: -Infinity, moving: false, flushing: false });
    this.homes = REGIONS.map(home);
    const first = this.homes.find((h) => h.region === HOME)!;
    first.active = true;
    for (const h of this.homes) if (h !== first) h.next = first;
    this.known = Object.fromEntries(REGIONS.map((r) => [r, first]));
    if (!read) return;
    for (const region of REGIONS) for (let i = 0; i < o.copies; i++) this.readers.push({ region, box: new Box(w, region), logic: make(), length: 0, early: new Map(), asOf: 0, sent: 0 });
    if (o.copies) {
      // The writer's timer keeps it awake for the whole run, and it is billed for that.
      first.box.timer = true;
      const beat = () => {
        const h = this.home();
        if (h && !h.gate) this.push(h);
        w.clock.after(o.beatMs, beat);
      };
      w.clock.after(0, beat);
    }
  }

  /** The newest active home. */
  home() {
    return this.homes.filter((h) => h.active).sort((a, b) => b.movedAt - a.movedAt)[0];
  }

  // ---- calls -----------------------------------------------------------------

  call(region: Region, m: string, a: any): Promise<any> {
    if (m === this.read && this.readers.length) {
      const near = this.readers.filter((r) => r.region === region);
      const c = near[Math.floor(this.w.rand() * near.length)]!;
      return this.w.send(region, c.box, () => {
        const now = this.w.clock.now();
        if (now - c.asOf > this.o.staleMs && this.o.lie !== "stream stops") return this.toWriter(region, m, a, region);
        return c.logic.apply(m, a, now).value;
      });
    }
    return this.toWriter(region, m, a, region);
  }

  private async toWriter(from: Region, m: string, a: any, caller: Region) {
    const { value, home } = await this.visit(from, this.known[caller]!, m, a, caller);
    // A slow answer from an earlier home must not undo what the router has learned since.
    if (home.movedAt >= this.known[caller]!.movedAt) this.known[caller] = home;
    return value;
  }

  private visit(from: Region, h: Home, m: string, a: any, caller: Region): Promise<{ value: any; home: Home }> {
    return this.w.send(from, h.box, async () => {
      while (h.gate) await h.gate;
      if (!h.active) return this.visit(h.region, h.next!, m, a, caller); // costs this object a call too
      const now = this.w.clock.now();
      const out = h.logic.apply(m, a, now);
      if (m !== this.read) h.log.push({ m, a, now, wrote: out.write || this.memory });
      const upto = h.log.length;
      this.consider(h, caller);
      if (out.write) await h.box.commit();
      if (out.write || (this.memory && m !== this.read)) {
        h.safe = Math.max(h.safe, upto);
        this.flushSoon(h);
      }
      return { value: out.value, home: h };
    });
  }

  // ---- the stream to the read copies -------------------------------------------

  private flushSoon(h: Home) {
    if (h.flushing || !this.readers.length) return;
    h.flushing = true;
    this.w.clock.after(this.o.streamMs, () => {
      h.flushing = false;
      if (h.active) this.push(h);
    });
  }
  private push(h: Home) {
    if (this.o.lie === "stream stops" && this.w.clock.now() > 20_000) return;
    for (const c of this.readers) {
      const from = c.sent;
      const ops = h.log.slice(from, h.safe);
      c.sent = Math.max(from, h.safe);
      const asOf = this.w.clock.now();
      // An overloaded copy did not take it. Send from there again next time.
      this.w.send(h.region, c.box, () => this.hear(c, from, ops, asOf), GOSSIP_CPU).catch(() => {
        c.sent = Math.min(c.sent, from);
        this.flushSoon(this.home() ?? h);
      });
    }
  }
  private hear(c: ReadCopy, from: number, ops: Op[], asOf: number) {
    if (from > c.length) return void c.early.set(from, ops);
    for (const op of ops.slice(c.length - from)) {
      c.logic.apply(op.m, op.a, op.now);
      if (op.wrote) this.worstLag = Math.max(this.worstLag, this.w.clock.now() - op.now);
    }
    c.length = Math.max(c.length, from + ops.length);
    c.asOf = Math.max(c.asOf, asOf);
    for (const [at, more] of c.early)
      if (at <= c.length) {
        c.early.delete(at);
        this.hear(c, at, more, c.asOf);
      }
  }

  // ---- moving ------------------------------------------------------------------

  /** Counts a call, and decides with it. There is no timer, so an object that nobody calls can sleep. */
  private consider(h: Home, caller: Region) {
    const rule = this.o.move;
    if (!rule) return;
    const now = this.w.clock.now();
    const fade = Math.exp(-Math.min((now - h.seenAt) / rule.tauMs, 1 / rule.calls));
    for (const r of REGIONS) h.seen[r] = (h.seen[r] ?? 0) * fade;
    h.seen[caller]!++;
    h.seenAt = now;
    if (h.moving || now - h.movedAt < rule.cooldownMs) return;
    const total = REGIONS.reduce((n, r) => n + h.seen[r]!, 0);
    if (total < rule.calls / 2) return; // just started
    const cost = (to: Region) => REGIONS.reduce((n, r) => n + h.seen[r]! * latency.rttMs(r, to), 0);
    const best = REGIONS.reduce((x, r) => (cost(r) < cost(x) ? r : x), h.region);
    if (best !== h.region && cost(h.region) - cost(best) >= rule.gain * cost(h.region)) void this.move(h, best);
  }

  async move(h: Home, region: Region) {
    const { clock } = this.w;
    const to = this.homes.find((x) => x.region === region)!;
    h.moving = true;
    // 1. Pre-copy, while the old home serves.
    const copied = h.log.length;
    await clock.sleep(this.o.startMs + (copied * RECORD) / this.o.bytesPerMs);
    await this.retry(() => this.w.send(h.region, to.box, () => to.box.commit(), GOSSIP_CPU));
    to.box.rows += Math.floor((copied * RECORD) / PIECE);
    // 2. Pause. What is in flight, and the intent to move, must be on disk first.
    let open!: () => void;
    const lie = this.o.lie;
    if (lie !== "two homes") h.gate = new Promise((r) => (open = r));
    const from = clock.now();
    await h.box.commit();
    // 3. The tail. The new home builds its own state from what it was sent.
    const log = h.log.slice(0, lie === "forgets the tail" ? copied : undefined);
    const seen = { ...h.seen };
    await clock.sleep(this.o.extraPauseMs + ((h.log.length - copied) * RECORD) / this.o.bytesPerMs);
    await this.retry(() =>
      this.w.send(
        h.region,
        to.box,
        async () => {
          await to.box.commit();
          if (to.active) return; // a repeat
          Object.assign(to, { logic: build(this.make, log), log, safe: log.length, active: true, next: null, seen, seenAt: clock.now(), movedAt: clock.now(), moving: false });
          if (this.readers.length) [h.box.timer, to.box.timer] = [false, true];
          this.flushSoon(to);
        },
        GOSSIP_CPU,
      ),
    );
    this.moves.push({ at: from, to: region, pauseMs: clock.now() - from });
    // 4. From now on the old home only forwards.
    if (lie !== "two homes") [h.active, h.next, h.gate, h.moving] = [false, to, null, false];
    else this.known[region] = to; // its own region hears of it; the others go on with the old one
    open?.();
  }
  /** Once a move has begun there is no way back, so repeat until the new home answers. */
  private async retry(f: () => Promise<unknown>) {
    for (;;) {
      try {
        return void (await f());
      } catch {
        await this.w.clock.sleep(50);
      }
    }
  }

  async settle() {
    while (this.homes.some((h) => h.moving && h.active) && this.o.lie !== "two homes") await this.w.clock.sleep(10);
    return this.home()!.logic.final();
  }
}

export interface Control extends System {
  objects: Obj[];
}
/** Writes that stay in memory in the atlas's plain code, and that copies must still see. */
const inMemory = (w: Workload) => w.name === "presence";

export class Single extends World implements Control {
  objects: Obj[];
  constructor(seed: number, w: Workload, l: Load, o: Partial<Options>, cpuMs = 1) {
    super(seed, cpuMs);
    this.objects = [new Obj(this, () => w.logic(l), w.read, inMemory(w), { ...DEFAULTS, ...o })];
  }
  async start() {}
  call(region: Region, m: string, a: any): Promise<Answer> {
    return answer(this.objects[0]!.call(region, m, a));
  }
  final() {
    return this.objects[0]!.settle();
  }
}

/**
 * Not one object any more: the stock cut into `parts`, each an object with a
 * moving writer and read copies. What a team would do when 1,000 calls a
 * second are not enough. `route` names the parts to try, in order.
 */
export class Parts extends World implements Control {
  objects: Obj[];
  private empty: boolean[];
  constructor(
    seed: number,
    parts: (() => Logic)[],
    read: string,
    o: Partial<Options>,
    private partOf: (m: string, a: any) => number | null,
    private soldOut: (m: string, value: any) => boolean,
  ) {
    super(seed);
    this.objects = parts.map((make) => new Obj(this, make, read, false, { ...DEFAULTS, ...o }));
    this.empty = parts.map(() => false);
  }
  async start() {}
  call(region: Region, m: string, a: any): Promise<Answer> {
    const go = async () => {
      const n = this.objects.length;
      const fixed = this.partOf(m, a);
      if (fixed !== null) return this.objects[fixed]!.call(region, m, a);
      // Any part will do. The routers remember which are empty: stock never comes back here.
      const first = Math.floor(this.rand() * n);
      const order = this.objects.map((_, i) => (first + i) % n);
      let value: any;
      for (const i of [...order.filter((i) => !this.empty[i]), first]) {
        value = await this.objects[i]!.call(region, m, a);
        if (!this.soldOut(m, value)) return value;
        this.empty[i] = true;
      }
      return value;
    };
    return answer(go());
  }
  final() {
    return Promise.all(this.objects.map((x) => x.settle()));
  }
}
