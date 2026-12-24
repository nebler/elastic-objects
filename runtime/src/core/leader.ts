/**
 * The leader: the one node that orders exclusive ops.
 *
 * It also
 *  - holds the authoritative state and a log of recent deltas, so it can
 *    answer each copy's gossip with just what that copy has not seen;
 *  - is the escrow bank: it owns the unallocated token pool, grants shares to
 *    copies and reclaims them when it runs dry;
 *  - runs the control policy (spawn / retire copies, move itself);
 *  - serves ops for regions that have no copy, so a cold object is simply
 *    one ordinary Durable Object.
 *
 * Moving the leader is a fenced handoff between two distinct DOs, because a
 * DO cannot move: pre-copy the state to a new DO in the target region, pause,
 * drain in-flight ops, ship the tail, then seal the old leader. A sealed
 * leader never commits again; it only forwards to its successor.
 */
import { Tokens, type Range } from "./escrow.js";
import { EventLog, RateMeter, type ElasticEvent, type EventKind } from "./events.js";
import type { GossipReply } from "./copy.js";
import { type Deps, type OpRequest, type Outcome, type Topology, clone, names } from "./node.js";
import { decide } from "./policy.js";
import { Replica, overloaded } from "./replica.js";

interface CopyRecord {
  region: string;
  /** Unused tokens the copy last reported. */
  share: number;
  /** Smoothed utilization of the copy's virtual CPU. */
  util: number;
}

interface LogEntry {
  ver: number;
  from: string;
  delta: unknown;
}

/** Everything a new leader needs: sent in two parts during a handoff. */
interface LeaderImage {
  state: unknown;
  ver: number;
  seq: number;
  params: unknown;
  pool: Range[];
  minted: number;
  copies: [string, CopyRecord][];
  nextCopy: number;
  topoVersion: number;
  events: ElasticEvent[];
  demand: Record<string, number>;
  exDemand: Record<string, number>;
  lastMoveAt: number;
  grants: [string, Range[]][];
  returnsApplied: [string, number[]][];
}

/** Tokens a copy hands back, numbered per copy so a resend is applied once. */
export interface TokenReturn {
  seq: number;
  ranges: Range[];
}

const LOG_MAX = 4000;

export class Leader extends Replica {
  private obj: string;
  private epoch: number;
  private gen: number;
  private active = false;
  private retired = false;
  /** Set when sealed by a handoff: every message is forwarded here. */
  private movedTo: string | null = null;
  private gate: Promise<void> | null = null;
  private inflight = 0;

  private ver = 0;
  private seq = 0;
  private log: LogEntry[] = [];
  /**
   * The log can answer a copy whose `sinceVer` is at least this; anyone older
   * gets a snapshot. It is the version just before the first entry the log
   * still covers, which is not the same as `log[0].ver - 1` when the log is
   * empty (e.g. right after a handoff with an empty tail).
   */
  private logFloor = 0;
  private params: unknown;

  readonly pool = new Tokens();
  private minted = 0;
  private reclaiming: Promise<void> | null = null;
  /** Borrow request id -> grant, so retries are idempotent. */
  private grants = new Map<string, Range[]>();
  /** Copy -> return seqs already added to the pool, so a resent return is not added twice. */
  private returnsApplied = new Map<string, number[]>();

  private copies = new Map<string, CopyRecord>();
  private nextCopy = 0;
  private topoVersion = 0;
  private events = new EventLog();
  private demand = new RateMeter();
  private exDemand = new RateMeter();
  private lowSince: Record<string, number> = {};
  private lastMoveAt = 0;
  private lastTickAt = 0;
  private lastControl = 0;
  /** Control actions (spawn, retire, handoff) run one at a time under this lock. */
  private lock: Promise<unknown> = Promise.resolve();

  constructor(name: string, deps: Deps) {
    super(name, deps);
    const p = names.parse(name);
    this.obj = p.obj;
    this.epoch = p.epoch;
    this.gen = Number(name.split("/").pop());
  }

  async handle(method: string, args: any): Promise<unknown> {
    if (this.movedTo && method !== "prepare" && method !== "activate") {
      return this.deps.net.call(this.region, this.movedTo, method, args); // sealed: forward
    }
    switch (method) {
      case "init": return this.init(args);
      case "op": return this.op(args);
      case "sequence": return this.sequence(args);
      case "gossip": return this.gossip(args);
      case "borrow": return this.borrow(args);
      case "stats": return this.stats();
      case "audit": return this.audit();
      case "moveTo": await this.locked(() => this.handoff(args.region)); return { ok: true, leader: this.movedTo ?? this.name };
      case "prepare": return this.prepare(args);
      case "activate": return this.activate(args);
      case "retire": return this.retire();
      case "logEvent": this.event(args.kind, args.region, args.detail); return { ok: true };
      default: throw new Error(`leader: unknown method ${method}`);
    }
  }

  // ---- lifecycle -----------------------------------------------------------

  private async init(m: { params: unknown }) {
    const { def, clock } = this.deps;
    if (this.active || this.retired || this.minted > 0) return { ok: true }; // idempotent: never mint twice
    this.params = m.params;
    if (def.init) this.applyDelta(def.init(m.params), this.name);
    if (def.escrow) this.mint(def.escrow.total(m.params));
    this.active = true;
    this.lastControl = this.lastTickAt = this.lastMoveAt = clock.now();
    this.event("reset", this.region, `epoch ${this.epoch}`);
    this.deps.setTick(this.deps.config.gossipMs);
    await this.publishTopology();
    return { ok: true };
  }

  private async retire() {
    this.retired = true;
    this.deps.setTick(null);
    await Promise.all(
      [...this.copies.keys()].map((c) => this.deps.net.call(this.region, c, "retire").catch(() => {})),
    );
    this.copies.clear();
    return { ok: true };
  }

  /**
   * Wait while a handoff is pausing this leader, then count the op as in
   * flight so the handoff can wait for it to finish.
   */
  private async enter(): Promise<boolean> {
    while (this.gate) await this.gate;
    if (this.movedTo || this.retired || !this.active) return false;
    this.inflight++;
    return true;
  }

  private leave() {
    this.inflight--;
  }

  /** Run `fn` as an in-flight op, or forward it if the leader was sealed meanwhile. */
  private async guarded<T>(method: string, args: unknown, fn: () => Promise<T>): Promise<T> {
    if (!(await this.enter())) {
      if (this.movedTo) return this.deps.net.call(this.region, this.movedTo, method, args);
      return { ok: false, reason: "retired" } as T;
    }
    try {
      return await fn();
    } finally {
      this.leave();
    }
  }

  // ---- ops -----------------------------------------------------------------

  op(req: OpRequest): Promise<Outcome> {
    return this.guarded("op", req, () => this.opInner(req));
  }

  private async opInner(req: OpRequest): Promise<Outcome> {
    const { def, config } = this.deps;
    const cls = def.classOf(req.op);
    if (cls === undefined) return { ok: false, reason: "error", detail: `unknown op ${req.op}` };
    const slot = await this.cpu.run(config.cpuMs[cls], () => true);
    if (!slot) return overloaded;
    this.load.add(req.origin);
    switch (cls) {
      case "read": return this.serveRead(req);
      case "merge": return this.serveMerge(req);
      case "exclusive": return this.runExclusive(req);
      case "escrow": {
        const n = this.tokensFor(req);
        if (this.pool.count < n) await this.reclaim(null);
        if (this.pool.count < n) return this.exhausted(req);
        return this.spendEscrow(req, this.pool.take(n));
      }
    }
  }

  /** Exclusive ops run synchronously, so each one sees exactly the ops ordered before it. */
  private runExclusive(req: OpRequest): Outcome {
    this.exDemand.add(req.origin);
    const seq = ++this.seq;
    const fn = this.deps.def.exclusive![req.op]!;
    const { result, delta } = fn(this.state, req.args, {
      ...this.ctx(req),
      seq,
      mint: (n) => this.mint(n),
    });
    if (delta !== undefined) this.applyDelta(delta, this.name);
    return { ok: true, value: { result, seq }, served: this.name };
  }

  /**
   * Continuation shipping in its simplest form: a list of steps that must run
   * in order is sent here once, instead of paying one WAN round trip per step.
   */
  private async sequence(m: { steps: { op: string; args: unknown }[]; origin: string }) {
    const out: Outcome[] = [];
    for (const s of m.steps) out.push(await this.op({ op: s.op, args: s.args, origin: m.origin }));
    return out;
  }

  private mint(n: number) {
    this.pool.add([this.minted, this.minted + n]);
    this.minted += n;
  }

  protected stalenessMs(): number {
    return 0;
  }

  protected applyDelta(delta: unknown, from: string): void {
    this.state = this.deps.def.join(this.state, delta);
    this.log.push({ ver: ++this.ver, from, delta });
    if (this.log.length > LOG_MAX) {
      this.log.splice(0, this.log.length - LOG_MAX / 2);
      this.logFloor = this.log[0]!.ver - 1;
    }
  }

  /**
   * Add returned tokens to the pool, each return at most once. A copy resends
   * a return until a gossip reply acknowledges it (a lost reply would
   * otherwise either leak the tokens or, if re-added to its share, sell them
   * twice). `floor` is the copy's oldest unacknowledged seq: anything below it
   * will never be resent, so it can be forgotten.
   */
  private applyReturns(from: string, returns: TokenReturn[], floor?: number): number {
    let applied = this.returnsApplied.get(from) ?? [];
    if (floor !== undefined) applied = applied.filter((s) => s >= floor);
    let n = 0;
    for (const r of returns) {
      if (applied.includes(r.seq)) continue;
      applied.push(r.seq);
      this.pool.addAll(r.ranges);
      n += r.ranges.reduce((s, [lo, hi]) => s + hi - lo, 0);
    }
    this.returnsApplied.set(from, applied);
    return n;
  }

  // ---- gossip --------------------------------------------------------------

  private gossip(m: {
    from: string;
    region: string;
    sinceVer: number;
    delta?: unknown;
    returns?: TokenReturn[];
    returnFloor?: number;
    share: number;
    load?: Record<string, number>;
    util?: number;
  }): Promise<GossipReply> {
    return this.guarded("gossip", m, async () => {
      await this.cpu.run(this.deps.config.cpuMs.gossip, () => true);
      if (m.delta) this.applyDelta(m.delta, m.from);
      if (m.returns) this.applyReturns(m.from, m.returns, m.returnFloor);
      if (m.load) this.demand.addAll(m.load);
      const rec = this.copies.get(m.from);
      if (rec) {
        rec.share = m.share;
        if (m.util !== undefined) rec.util = 0.7 * rec.util + 0.3 * m.util;
      }
      const reply: GossipReply = { ver: this.ver, at: this.deps.clock.now(), leader: this.name };
      if (!rec) reply.retire = true;
      if (m.sinceVer >= this.logFloor) {
        // Delta-state reply: join every entry this copy has not seen (skip its own).
        const { def } = this.deps;
        let acc: unknown = null;
        for (let i = this.log.length - 1; i >= 0 && this.log[i]!.ver > m.sinceVer; i--) {
          const e = this.log[i]!;
          if (e.from !== m.from) acc = def.join(acc ?? def.state(), e.delta);
        }
        if (acc) reply.delta = acc;
      } else {
        reply.snapshot = this.state; // too far behind the log: send everything
      }
      return reply;
    });
  }

  // ---- escrow bank ---------------------------------------------------------

  private borrow(m: { id: string; from: string; region: string; want: number }) {
    return this.guarded("borrow", m, async () => {
      const seen = this.grants.get(m.id);
      if (seen) return { ranges: seen, exhausted: false, leader: this.name };
      await this.cpu.run(this.deps.config.cpuMs.exclusive, () => true);
      if (this.pool.count === 0) await this.reclaim(m.from);
      // Never hand out more than half of what is left, so the tail is shared.
      const give = Math.min(m.want, Math.max(1, Math.ceil(this.pool.count / 2)));
      const ranges = this.pool.split(give);
      const n = ranges.reduce((s, [lo, hi]) => s + hi - lo, 0);
      this.grants.set(m.id, ranges);
      if (this.grants.size > 1000) this.grants.delete(this.grants.keys().next().value!);
      // A borrow is the exclusive part of escrow ops: weight it by the tokens it
      // carries (≈ that region's buys), not by how often a small region asks.
      this.exDemand.add(m.region, n);
      const rec = this.copies.get(m.from);
      if (rec) rec.share += n;
      if (n > 0) this.event("borrow", m.region, `${n} tokens to ${m.from.split("/").slice(-2).join("/")}`);
      return { ranges, exhausted: this.pool.count === 0 && n === 0, leader: this.name };
    });
  }

  /** Pool is empty: ask copies that still hold tokens for half of them back. */
  private reclaim(except: string | null): Promise<void> {
    this.reclaiming ??= (async () => {
      const holders = [...this.copies].filter(([n, r]) => n !== except && r.share > 0);
      if (holders.length === 0) return;
      let got = 0;
      await Promise.all(
        holders.map(async ([name, rec]) => {
          try {
            const r: TokenReturn | null = await this.deps.net.call(this.region, name, "release", { fraction: 0.5 });
            const n = r ? this.applyReturns(name, [r]) : 0;
            rec.share = Math.max(0, rec.share - n);
            got += n;
          } catch {
            /* unreachable copy keeps its share */
          }
        }),
      );
      this.event("reclaim", this.region, `${got} tokens from ${holders.length} copies`);
    })().finally(() => (this.reclaiming = null));
    return this.reclaiming;
  }

  // ---- control loop ---------------------------------------------------------

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn);
    this.lock = run.catch(() => {});
    return run;
  }

  async tick(): Promise<void> {
    const now = this.deps.clock.now();
    if (!this.active || this.movedTo || this.retired) return;
    if (now - this.lastControl < this.deps.config.controlMs) return;
    this.lastControl = now;
    await this.locked(() => (this.active && !this.movedTo ? this.control(now) : Promise.resolve()));
  }

  private async control(now: number) {
    const { config, latency } = this.deps;
    const elapsed = now - this.lastTickAt;
    this.lastTickAt = now;
    this.demand.addAll(this.load.drain());
    const demand = this.demand.tick(elapsed);
    const exDemand = this.exDemand.tick(elapsed);
    for (const r of latency.regions) {
      const low = (demand[r] ?? 0) < config.spawnOpsPerSec / 2;
      if (!low) delete this.lowSince[r];
      else this.lowSince[r] ??= now;
    }
    const d = decide(
      {
        now,
        regions: latency.regions,
        copies: [...this.copies].map(([name, c]) => ({ name, region: c.region, util: c.util })),
        demand,
        exclusiveDemand: exDemand,
        leaderRegion: this.region,
        lastLeaderMoveAt: this.lastMoveAt,
        lowSince: this.lowSince,
      },
      config,
      latency,
    );
    await Promise.all([...d.spawn.map((r) => this.spawnCopy(r)), ...d.retire.map((n) => this.retireCopy(n))]);
    if (d.moveLeaderTo) await this.handoff(d.moveLeaderTo);
  }

  /** Create a copy: it gets a full snapshot first and is listed only once ready. */
  async spawnCopy(region: string): Promise<string> {
    const name = names.copy(this.obj, this.epoch, region, this.nextCopy++);
    await this.deps.net.call(this.region, name, "init", {
      leader: this.name,
      snapshot: this.state,
      ver: this.ver,
      at: this.deps.clock.now(),
    });
    this.copies.set(name, { region, share: 0, util: 0 });
    this.event("spawn", region, name.split("/").slice(-2).join("/"));
    await this.publishTopology();
    return name;
  }

  /** Unlist a copy first (routers stop sending), then let it drain and return its tokens. */
  async retireCopy(name: string): Promise<void> {
    const rec = this.copies.get(name);
    if (!rec) return;
    this.copies.delete(name);
    await this.publishTopology();
    this.event("retire", rec.region, name.split("/").slice(-2).join("/"));
    await this.deps.net.call(this.region, name, "retire").catch(() => {});
  }

  private event(kind: EventKind, region: string, detail: string) {
    this.events.push({ t: this.deps.clock.now(), kind, region, detail });
  }

  private topology(): Topology {
    return {
      epoch: this.epoch,
      version: ++this.topoVersion,
      leader: { name: this.name, region: this.region },
      copies: [...this.copies].map(([name, c]) => ({ name, region: c.region })),
    };
  }

  private async publishTopology() {
    const dir = names.directory(this.obj, this.deps.config.home);
    await this.deps.net.call(this.region, dir, "setTopology", this.topology());
  }

  // ---- handoff -------------------------------------------------------------

  private image(): LeaderImage {
    return {
      state: this.state,
      ver: this.ver,
      seq: this.seq,
      params: this.params,
      pool: this.pool.ranges,
      minted: this.minted,
      copies: [...this.copies],
      nextCopy: this.nextCopy,
      topoVersion: this.topoVersion,
      events: this.events.all(),
      demand: this.demand.rates,
      exDemand: this.exDemand.rates,
      lastMoveAt: this.lastMoveAt,
      grants: [...this.grants],
      returnsApplied: [...this.returnsApplied],
    };
  }

  /**
   * Move leadership to a new DO in `region`.
   *  1. pre-copy: send a full image while still serving;
   *  2. pause: hold new ops at the gate, wait for in-flight ones to finish;
   *  3. catch-up: send the deltas since the pre-copy plus the bank and policy state;
   *  4. seal: from now on this DO only forwards to the new leader.
   */
  async handoff(region: string): Promise<void> {
    if (!this.active || this.retired || this.movedTo || region === this.region) return;
    const { net, clock } = this.deps;
    const next = names.leader(this.obj, this.epoch, region, this.gen + 1);
    const from = this.region;

    const pre = this.image();
    await net.call(this.region, next, "prepare", clone(pre));

    let open!: () => void;
    this.gate = new Promise((r) => (open = r));
    const pausedAt = clock.now();
    while (this.inflight > 0) await clock.sleep(1);

    if (this.retired) {
      // A reset retired this epoch while we were pre-copying: do not activate
      // a successor, or it would keep serving (and selling) in a dead epoch.
      this.gate = null;
      open();
      return;
    }
    // If the log was trimmed past the pre-copy, the tail has a gap: ship the
    // whole state instead.
    const gap = this.logFloor > pre.ver;
    const tail = gap ? [] : this.log.filter((e) => e.ver > pre.ver);
    this.lastMoveAt = clock.now();
    const activation = clone({ image: { ...this.image(), state: gap ? this.state : undefined }, tail, base: gap ? this.ver : pre.ver });
    // Once the gate is closed there is no safe way back: if the call threw,
    // `next` may or may not be serving. Reopening here could make two
    // leaders, so retry (activate is idempotent) with the gate still closed.
    for (;;) {
      try {
        await net.call(this.region, next, "activate", activation);
        break;
      } catch {
        if (this.retired) {
          await net.call(this.region, next, "retire").catch(() => {});
          this.gate = null;
          open();
          return;
        }
        await clock.sleep(this.deps.config.gossipMs);
      }
    }
    this.movedTo = next;
    this.active = false;
    this.deps.setTick(null);
    this.gate = null;
    open();
    // A reset that arrived during the activate call retired us but not the
    // successor: pass it on (later messages are forwarded anyway).
    if (this.retired) await net.call(this.region, next, "retire").catch(() => {});
    const pauseMs = clock.now() - pausedAt;
    // The new leader owns the event log now; record the move there.
    await net
      .call(this.region, next, "logEvent", { kind: "leader_move", region, detail: `${from} → ${region}, paused ${pauseMs.toFixed(0)} ms` })
      .catch(() => {});
  }

  private prepare(img: LeaderImage) {
    this.state = img.state;
    this.ver = img.ver;
    return { ok: true };
  }

  private async activate(m: { image: LeaderImage; tail: LogEntry[]; base: number }) {
    const { def, clock } = this.deps;
    if (this.active || this.retired) return { ok: true }; // a retried activate
    const img = m.image;
    if (img.state !== undefined) this.state = img.state;
    for (const e of m.tail) this.state = def.join(this.state, e.delta);
    this.log = m.tail;
    // Copies that synced before `base` must get a snapshot: this log starts there.
    this.logFloor = m.base;
    this.ver = img.ver;
    this.seq = img.seq;
    this.params = img.params;
    this.pool.ranges = [];
    this.pool.addAll(img.pool);
    this.minted = img.minted;
    this.copies = new Map(img.copies);
    this.nextCopy = img.nextCopy;
    this.topoVersion = img.topoVersion;
    this.events.load(img.events);
    this.demand.rates = img.demand;
    this.exDemand.rates = img.exDemand;
    this.lastMoveAt = img.lastMoveAt;
    this.lastControl = this.lastTickAt = clock.now();
    this.grants = new Map(img.grants);
    this.returnsApplied = new Map(img.returnsApplied);
    this.active = true;
    this.deps.setTick(this.deps.config.gossipMs);
    await this.publishTopology();
    return { ok: true };
  }

  // ---- stats ---------------------------------------------------------------

  private stats() {
    const copies: Record<string, number> = {};
    const shares: Record<string, number> = {};
    for (const r of this.deps.latency.regions) copies[r] = 0;
    for (const c of this.copies.values()) {
      copies[c.region]! += 1;
      shares[c.region] = (shares[c.region] ?? 0) + c.share;
    }
    return {
      leader: this.name,
      leaderRegion: this.region,
      epoch: this.epoch,
      copies,
      shares,
      pool: this.pool.count,
      minted: this.minted,
      demand: this.demand.rates,
      exclusiveDemand: this.exDemand.rates,
      summary: this.deps.def.summary?.(this.state) ?? {},
      events: this.events.recent(50),
    };
  }

  /** Flush every copy, then report the authoritative state and where all tokens are. */
  private async audit() {
    const shares: Record<string, number> = {};
    await Promise.all(
      [...this.copies.keys()].map(async (c) => {
        const r: { share: number } = await this.deps.net.call(this.region, c, "flush");
        shares[c] = r.share;
      }),
    );
    // Flushing copies means the leader may have been handed off meanwhile; still fine to read.
    return { state: this.state, pool: this.pool.count, shares, minted: this.minted };
  }
}
