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
 *
 * Everything the leader needs to resume is in its journal: state, the escrow
 * bank, which copies exist, and how far a handoff got. A restarted leader
 * keeps its gate closed until the directory confirms its epoch is current.
 */
import { Tokens, type Range } from "./escrow.js";
import { EventLog, RateMeter, type ElasticEvent, type EventKind } from "./events.js";
import type { CopyReport, GossipReply } from "./copy.js";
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
  grants: [string, Grant][];
  returnsApplied: [string, number[]][];
  returnFloor: [string, number][];
  unlisted: string[];
}

/** The latest grant made to a copy. A copy has at most one borrow outstanding. */
interface Grant {
  seq: number;
  ranges: Range[];
}

/** What `audit()` reports. */
export interface Audit {
  state: any;
  /** Tokens in the leader's pool. */
  pool: number;
  /** Tokens held by each copy, counting those in flight between it and the leader. */
  shares: Record<string, number>;
  minted: number;
  /** The part of `shares` that was in flight. */
  inTransit: number;
  /**
   * True: one consistent snapshot, so `pool + Σ shares + spent == minted`
   * exactly. False: some copies did not answer; their sales are missing from
   * `state` and their tokens from `shares`, so the sum is only a lower bound.
   */
  consistent: boolean;
  /** Copies that did not answer. */
  missing: string[];
}

/** Tokens a copy hands back, numbered per copy so a resend is applied once. */
export interface TokenReturn {
  seq: number;
  ranges: Range[];
}

const LOG_MAX = 4000;
/** How long the leader waits for a copy's report before calling it unreachable. */
const REPORT_TIMEOUT_MS = 2000;

const size = (rs: Range[]) => rs.reduce((s, [lo, hi]) => s + hi - lo, 0);

export class Leader extends Replica {
  private obj: string;
  private epoch: number;
  private gen: number;
  private active = false;
  private retired = false;
  /** Set when sealed by a handoff: every message is forwarded here. */
  private movedTo: string | null = null;
  /**
   * Set before the first `activate` is sent and cleared when the handoff is
   * settled. While it is set, that DO may already be the leader, so this one
   * must not serve, not even after a restart: it finishes the handoff first.
   */
  private handoffTo: string | null = null;
  /** Version of the state a `prepare` left here, or -1. */
  private preparedVer = -1;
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
  /** Copy -> its latest grant, so a repeated borrow gets the same one. */
  private grants = new Map<string, Grant>();
  /** Copy -> return seqs already added to the pool, so a resent return is not added twice. */
  private returnsApplied = new Map<string, number[]>();
  /** Copy -> every return below this seq is settled. Only grows: a restarted copy may resend old ones. */
  private returnFloor = new Map<string, number>();

  private copies = new Map<string, CopyRecord>();
  /**
   * Copies that exist but are not in the topology: being started, or retired
   * and not yet drained. They may hold tokens. A copy in neither list is
   * finished, and its late messages must not move tokens.
   */
  private unlisted = new Set<string>();
  /** Unlisted because `init` is under way, so do not tell them to retire. */
  private starting = new Set<string>();
  private nextCopy = 0;
  private topoVersion = 0;
  /** Last topology version the directory is known to have. */
  private topoAcked = 0;
  private publishing = false;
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

  // ---- durability ----------------------------------------------------------

  protected sections() {
    return {
      role: () => ({ active: this.active, retired: this.retired, movedTo: this.movedTo, handoffTo: this.handoffTo }),
      bank: () => ({ pool: this.pool.ranges, minted: this.minted, seq: this.seq }),
      grants: () => [...this.grants],
      returns: () => ({ applied: [...this.returnsApplied], floor: [...this.returnFloor] }),
      copies: () => ({
        // Shares and utilization are hints that the next gossip refreshes.
        listed: [...this.copies].map(([name, c]) => [name, c.region]),
        unlisted: [...this.unlisted],
        nextCopy: this.nextCopy,
        topoVersion: this.topoVersion,
        lastMoveAt: this.lastMoveAt,
      }),
      // Written with checkpoints only: a crash may lose the latest events.
      history: () => ({ params: this.params, events: this.events.all() }),
    };
  }

  /** A sealed or retired leader never serves again, so its tombstone needs no state. */
  protected base() {
    return this.movedTo || this.retired ? null : { state: this.state, ver: this.ver };
  }

  protected async recover() {
    const rec = await this.journal.load();
    if (!rec) return;
    const { role, bank, grants, returns, copies, history } = rec.sections;
    ({ active: this.active, retired: this.retired, movedTo: this.movedTo, handoffTo: this.handoffTo } = role);
    if (this.retired && this.handoffTo) void this.retireSuccessor(this.handoffTo);
    if (this.movedTo || this.retired || !this.active) return;
    const { def, clock, config, setTick } = this.deps;
    this.state = rec.base.state;
    this.ver = this.logFloor = rec.base.ver;
    for (const e of rec.entries as LogEntry[]) {
      this.state = def.join(this.state, e.delta);
      this.ver = e.ver;
    }
    this.log = rec.entries;
    this.pool.ranges = bank.pool;
    this.minted = bank.minted;
    this.seq = bank.seq;
    this.grants = new Map(grants);
    this.returnsApplied = new Map(returns.applied);
    this.returnFloor = new Map(returns.floor);
    // A share of 1 means "unknown, but worth asking" to reclaim().
    this.copies = new Map(copies.listed.map(([name, region]: [string, string]) => [name, { region, share: 1, util: 0 }]));
    this.unlisted = new Set(copies.unlisted);
    this.nextCopy = copies.nextCopy;
    this.topoVersion = copies.topoVersion;
    this.lastMoveAt = copies.lastMoveAt;
    this.params = history.params;
    this.events.load(history.events);
    this.event("recover", this.region, this.name.split("/").slice(-2).join("/"));
    this.lastControl = this.lastTickAt = clock.now();
    setTick(config.gossipMs);

    // Re-fence before serving anything, in the background so that a `retire`
    // can still get in while the directory is unreachable.
    const open = this.closeGate();
    const to = this.handoffTo;
    void this.locked(() => (to ? this.finishHandoff(to, null, open) : this.refence().finally(open))).catch(() => {});
  }

  /** Ask the directory whether this epoch is still the current one; retire if not. */
  private async refence() {
    this.topoVersion++;
    this.journal.mark("copies");
    for (let n = 0; !this.retired; n++) {
      try {
        return await this.pushTopology();
      } catch {
        await this.backoff(n);
      }
    }
  }

  // ---- messages ------------------------------------------------------------

  protected async dispatch(method: string, args: any): Promise<unknown> {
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
      case "audit": return this.audit(args);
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
    if (this.active || this.retired || this.minted > 0 || this.preparedVer >= 0) return { ok: true }; // idempotent: never mint twice
    this.params = m.params;
    if (def.init) this.applyDelta(def.init(m.params), this.name);
    if (def.escrow) this.mint(def.escrow.total(m.params));
    this.active = true;
    this.journal.checkpoint();
    this.lastControl = this.lastTickAt = this.lastMoveAt = clock.now();
    this.event("reset", this.region, `epoch ${this.epoch}`);
    this.deps.setTick(this.deps.config.gossipMs);
    await this.publishTopology();
    return { ok: true };
  }

  private async retire() {
    this.retired = true;
    this.journal.checkpoint(); // a tombstone: outlives everything the epoch wrote
    if (!this.handoffTo) this.deps.setTick(null);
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
      // To a copy "retired" means "your epoch is over", so say it only if it is.
      if (!this.retired && method !== "op") throw new Error(`leader ${this.name} is not active`);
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
      case "exclusive": {
        if (def.fresh?.includes(req.op)) {
          const missing = await this.pull();
          if (missing.length > 0) return { ok: false, reason: "error", detail: `${req.op} did not run: no fresh state from ${missing.join(", ")}` };
        }
        return this.runExclusive(req);
      }
      case "escrow": {
        const n = this.tokensFor(req);
        if (this.pool.count < n) await this.reclaim(null);
        if (this.pool.count < n) return this.exhausted(req);
        const tokens = this.pool.take(n);
        this.journal.mark("bank");
        return this.spendEscrow(req, tokens);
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
    this.journal.mark("bank"); // seq, and whatever was minted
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
    this.journal.mark("bank");
  }

  protected stalenessMs(): number {
    return 0;
  }

  protected applyDelta(delta: unknown, from: string): void {
    this.state = this.deps.def.join(this.state, delta);
    const entry: LogEntry = { ver: ++this.ver, from, delta };
    this.log.push(entry);
    this.journal.log(entry);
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
   * is settled, even if a restarted copy no longer remembers that.
   */
  private applyReturns(from: string, returns: TokenReturn[], floor = 0): number {
    const old = this.returnFloor.get(from) ?? 0;
    const min = Math.max(old, floor);
    const applied = (this.returnsApplied.get(from) ?? []).filter((s) => s >= min);
    let n = 0;
    for (const r of returns) {
      if (r.seq < min || applied.includes(r.seq)) continue;
      applied.push(r.seq);
      this.pool.addAll(r.ranges);
      n += size(r.ranges);
      this.journal.mark("bank");
      this.journal.mark("returns");
    }
    this.returnsApplied.set(from, applied);
    if (min > old) {
      this.returnFloor.set(from, min);
      this.journal.markSoft("returns"); // lost: the applied seqs are still listed
    }
    return n;
  }

  /** The copy is retired and empty: take back a grant it never received, and forget it. */
  private forget(from: string, borrowSeq: number) {
    const g = this.grants.get(from);
    if (g && g.seq > borrowSeq) this.pool.addAll(g.ranges);
    this.grants.delete(from);
    this.returnsApplied.delete(from);
    this.returnFloor.delete(from);
    this.unlisted.delete(from);
    for (const s of ["bank", "grants", "returns", "copies"]) this.journal.mark(s);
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
    /** The copy is retired and this message holds everything it had left. */
    final?: boolean;
    borrowSeq?: number;
    load?: Record<string, number>;
    util?: number;
  }): Promise<GossipReply> {
    return this.guarded("gossip", m, async () => {
      await this.cpu.run(this.deps.config.cpuMs.gossip, () => true);
      if (m.delta) this.applyDelta(m.delta, m.from);
      const rec = this.copies.get(m.from);
      if (rec || this.unlisted.has(m.from)) {
        if (m.returns) this.applyReturns(m.from, m.returns, m.returnFloor);
        if (m.final && !rec) this.forget(m.from, m.borrowSeq ?? 0);
      }
      if (m.load) this.demand.addAll(m.load);
      if (rec) {
        rec.share = m.share;
        if (m.util !== undefined) rec.util = 0.7 * rec.util + 0.3 * m.util;
      }
      const reply: GossipReply = { ver: this.ver, at: this.deps.clock.now(), leader: this.name };
      if (!rec && !this.starting.has(m.from)) reply.retire = true;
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

  private borrow(m: { id: string; seq: number; from: string; region: string; want: number }) {
    return this.guarded("borrow", m, async () => {
      const again = () => this.repeatedBorrow(m.from, m.seq);
      const seen = again();
      if (seen) return seen;
      await this.cpu.run(this.deps.config.cpuMs.exclusive, () => true);
      if (this.pool.count === 0) await this.reclaim(m.from);
      const raced = again(); // a retry of the same request may have overtaken this one
      if (raced) return raced;
      // Never hand out more than half of what is left, so the tail is shared.
      const give = Math.min(m.want, Math.max(1, Math.ceil(this.pool.count / 2)));
      const ranges = this.pool.split(give);
      const n = size(ranges);
      if (n > 0) {
        this.grants.set(m.from, { seq: m.seq, ranges });
        this.journal.mark("grants");
        this.journal.mark("bank");
      }
      // A borrow is the exclusive part of escrow ops: weight it by the tokens it
      // carries (≈ that region's buys), not by how often a small region asks.
      this.exDemand.add(m.region, n);
      const rec = this.copies.get(m.from);
      if (rec) rec.share += n;
      if (n > 0) this.event("borrow", m.region, `${n} tokens to ${m.from.split("/").slice(-2).join("/")}`);
      return { ranges, exhausted: this.pool.count === 0 && n === 0, leader: this.name };
    });
  }

  /** The answer to a borrow that must not be granted (again), or null. */
  private repeatedBorrow(from: string, seq: number) {
    const answer = (ranges: Range[]) => ({ ranges, exhausted: false, leader: this.name });
    if (!this.copies.has(from) && !this.unlisted.has(from)) return answer([]); // finished: a late message
    const last = this.grants.get(from);
    if (!last || seq > last.seq) return null;
    return answer(seq === last.seq ? last.ranges : []);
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
            // Skip it if the copy has drained since: its last gossip carried this return too.
            const n = r && (this.copies.has(name) || this.unlisted.has(name)) ? this.applyReturns(name, [r]) : 0;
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
    // Resend a topology the directory has not acknowledged (REVIEW.md #9).
    if (this.topoAcked < this.topoVersion && !this.publishing && !this.gate) void this.pushTopology().catch(() => {});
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
    // Durable before the message leaves, so a restart never reuses the name
    // and still knows the copy may exist. If it was never listed, its first
    // gossip tells it to retire.
    this.unlisted.add(name);
    this.starting.add(name);
    this.journal.mark("copies");
    try {
      const init = { leader: this.name, snapshot: this.state, ver: this.ver, at: this.deps.clock.now() };
      await this.retrying(name, "init", init);
      this.unlisted.delete(name);
      this.copies.set(name, { region, share: size(this.grants.get(name)?.ranges ?? []), util: 0 });
      this.journal.mark("copies");
    } finally {
      this.starting.delete(name);
    }
    this.event("spawn", region, name.split("/").slice(-2).join("/"));
    await this.publishTopology();
    return name;
  }

  /** Send an idempotent message up to 5 times. */
  private async retrying(to: string, method: string, args?: unknown): Promise<void> {
    const once = clone(args); // later attempts must say the same as the first
    for (let n = 0; ; n++) {
      try {
        return void (await this.deps.net.call(this.region, to, method, once));
      } catch (e) {
        if (n >= 4 || this.retired) throw e;
        await this.backoff(n);
      }
    }
  }

  /**
   * Unlist a copy first (routers stop sending), then let it drain and return
   * its tokens. If every `retire` is lost, the reply to its next gossip says so.
   */
  async retireCopy(name: string): Promise<void> {
    const rec = this.copies.get(name);
    if (!rec) return;
    this.copies.delete(name);
    this.unlisted.add(name);
    this.journal.mark("copies");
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
      version: this.topoVersion,
      leader: { name: this.name, region: this.region },
      copies: [...this.copies].map(([name, c]) => ({ name, region: c.region })),
    };
  }

  /** Publish a changed topology. If the message is lost, `tick` resends it. */
  private async publishTopology() {
    this.topoVersion++;
    this.journal.mark("copies");
    await this.pushTopology().catch(() => {});
  }

  private async pushTopology() {
    const t = this.topology();
    const dir = names.directory(this.obj, this.deps.config.home);
    this.publishing = true;
    try {
      const r = await this.deps.net.call<{ ok: boolean; current?: Topology }>(this.region, dir, "setTopology", t);
      // Rejected by a newer epoch: a reset happened and its `retire` has not reached us.
      if (!r.ok && r.current && r.current.epoch > this.epoch) await this.retire();
      else this.topoAcked = Math.max(this.topoAcked, t.version);
    } finally {
      this.publishing = false;
    }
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
      returnFloor: [...this.returnFloor],
      unlisted: [...this.unlisted],
    };
  }

  /**
   * Move leadership to a new DO in `region`.
   *  1. pre-copy: send a full image while still serving;
   *  2. pause: hold new ops at the gate, wait for in-flight ones to finish;
   *  3. catch-up: send the deltas since the pre-copy plus the bank and policy state;
   *  4. seal: from now on this DO only forwards to the new leader.
   *
   * Between 2 and 4 nobody serves. The intent (`handoffTo`) is durable before
   * `activate` is sent, and the new leader is durable before it answers, so a
   * crash of either at any point leaves exactly one leader once both are up.
   */
  async handoff(region: string): Promise<void> {
    if (!this.active || this.retired || this.movedTo || region === this.region) return;
    const { net, clock } = this.deps;
    const next = names.leader(this.obj, this.epoch, region, this.gen + 1);

    const pre = clone(this.image());
    await net.call(this.region, next, "prepare", pre);

    const open = this.closeGate();
    const pausedAt = clock.now();
    while (this.inflight > 0) await clock.sleep(1);
    // A reset may have retired this epoch while we were pre-copying: do not
    // activate a successor, or it would keep serving (and selling) in a dead epoch.
    if (this.retired) return open();
    this.handoffTo = next;
    this.lastMoveAt = clock.now();
    this.journal.mark("role");
    this.journal.mark("copies");
    // If the log was trimmed past the pre-copy, the tail has a gap: ship the
    // whole state instead.
    const tail = this.logFloor > pre.ver ? null : { log: this.log.filter((e) => e.ver > pre.ver), base: pre.ver };
    await this.finishHandoff(next, tail, open, pausedAt);
  }

  /** Hold new ops at the gate. Returns the function that opens it again. */
  private closeGate(): () => void {
    let open!: () => void;
    this.gate = new Promise((r) => (open = r));
    return () => {
      this.gate = null;
      open();
    };
  }

  /**
   * Activate `next` and seal this leader, with the gate closed. There is no
   * safe way back from here: if `activate` threw, `next` may or may not be
   * serving, and reopening could make two leaders. So retry until it answers.
   * After a restart this runs again, with the full state (`tail` null).
   */
  private async finishHandoff(next: string, tail: { log: LogEntry[]; base: number } | null, open: () => void, pausedAt = this.deps.clock.now()) {
    const { net, clock } = this.deps;
    const full = () => clone({ image: this.image(), tail: [] as LogEntry[], base: this.ver });
    let msg = tail ? clone({ image: { ...this.image(), state: undefined }, tail: tail.log, base: tail.base }) : full();
    for (let n = 0; ; n++) {
      if (this.retired) {
        open();
        return this.retireSuccessor(next);
      }
      try {
        const r = await net.call<{ ok: boolean }>(this.region, next, "activate", msg);
        if (r.ok) break;
        msg = full(); // it restarted and lost the pre-copy
      } catch {
        await this.backoff(n);
      }
    }
    const retired = this.retired;
    this.movedTo = next;
    this.active = false;
    if (!retired) this.handoffTo = null;
    this.journal.checkpoint(); // a tombstone that forwards
    this.deps.setTick(null);
    open();
    // A reset that arrived during the activate call retired us but not the
    // successor: pass it on (later messages are forwarded anyway).
    if (retired) return this.retireSuccessor(next);
    const pauseMs = clock.now() - pausedAt;
    // The new leader owns the event log now; record the move there.
    await net
      .call(this.region, next, "logEvent", {
        kind: "leader_move",
        region: names.regionOf(next),
        detail: `${this.region} → ${names.regionOf(next)}, paused ${pauseMs.toFixed(0)} ms`,
      })
      .catch(() => {});
  }

  /** This epoch was reset mid-handoff: make sure the successor stops, however long that takes. */
  private async retireSuccessor(next: string) {
    this.deps.setTick(this.deps.config.idleGossipMs); // so the host wakes us if we restart first
    for (let n = 0; ; n++) {
      try {
        await this.deps.net.call(this.region, next, "retire");
        break;
      } catch {
        await this.backoff(n);
      }
    }
    this.handoffTo = null;
    this.journal.mark("role");
    await this.journal.settled();
    this.deps.setTick(null);
  }

  private prepare(img: LeaderImage) {
    // A late duplicate must not touch a leader that has started (or finished).
    if (this.active || this.retired || this.movedTo) return { ok: true };
    this.state = img.state;
    this.ver = this.preparedVer = img.ver;
    return { ok: true };
  }

  private async activate(m: { image: LeaderImage; tail: LogEntry[]; base: number }) {
    const { def, clock } = this.deps;
    if (this.active || this.retired || this.movedTo) return { ok: true }; // a retried activate
    const img = m.image;
    // The tail only makes sense on top of the pre-copy it was cut from.
    if (img.state === undefined && this.preparedVer !== m.base) return { ok: false, need: "state" };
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
    this.unlisted = new Set(img.unlisted);
    this.nextCopy = img.nextCopy;
    this.topoVersion = img.topoVersion;
    this.events.load(img.events);
    this.demand.rates = img.demand;
    this.exDemand.rates = img.exDemand;
    this.lastMoveAt = img.lastMoveAt;
    this.lastControl = this.lastTickAt = clock.now();
    this.grants = new Map(img.grants);
    this.returnsApplied = new Map(img.returnsApplied);
    this.returnFloor = new Map(img.returnFloor);
    this.active = true;
    this.journal.checkpoint();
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
      storage: { ...this.journal.stats },
    };
  }

  // ---- looking at every copy -------------------------------------------------

  /** Ask one copy what it holds. Null if it stays unreachable. */
  private async report(name: string): Promise<CopyReport | null> {
    for (let n = 0; n < 3; n++) {
      try {
        const r = await Promise.race([
          this.deps.net.call<CopyReport>(this.region, name, "report"),
          this.deps.clock.sleep(REPORT_TIMEOUT_MS).then(() => null),
        ]);
        return r;
      } catch {
        await this.backoff(n);
      }
    }
    return null;
  }

  /**
   * Fetch and join every copy's unsent deltas. Afterwards the leader's state
   * includes every merge and escrow op acknowledged before the call. Returns
   * the copies that could not be reached.
   */
  private async pull(): Promise<string[]> {
    const missing: string[] = [];
    await Promise.all(
      [...this.copies.keys(), ...this.unlisted].map(async (name) => {
        const r = await this.report(name);
        if (!r) missing.push(name);
        else if (r.delta) this.applyDelta(r.delta, name);
      }),
    );
    return missing;
  }

  /**
   * A consistent snapshot of the state and of where every token is.
   *
   * The leader stands still meanwhile (gate closed, in-flight work drained).
   * Copies keep selling, but tokens only move between nodes through the
   * leader, so each copy's report can be placed against one fixed ledger no
   * matter when it was taken. Ops at the leader wait for the farthest copy.
   */
  private audit(args: unknown): Promise<Audit> {
    return this.locked(async () => {
      while (this.gate) await this.gate;
      if (this.movedTo) return this.deps.net.call<Audit>(this.region, this.movedTo, "audit", args);
      const open = this.closeGate();
      try {
        while (this.inflight > 0) await this.deps.clock.sleep(1);
        const { def } = this.deps;
        const state = def.join(def.state(), clone(this.state));
        const shares: Record<string, number> = {};
        const missing: string[] = [];
        let inTransit = 0;
        const holders = [...this.copies.keys(), ...this.unlisted];
        const reports = await Promise.all(holders.map((name) => this.report(name)));
        holders.forEach((name, i) => {
          const r = reports[i];
          if (!r) return void missing.push(name);
          if (r.delta) def.join(state, r.delta);
          const applied = this.returnsApplied.get(name) ?? [];
          const floor = this.returnFloor.get(name) ?? 0;
          const back = r.returning.filter((x) => x.seq >= floor && !applied.includes(x.seq));
          const grant = this.grants.get(name);
          let moving = back.reduce((s, x) => s + size(x.ranges), 0);
          if (grant && grant.seq > r.borrowSeq) moving += size(grant.ranges);
          inTransit += moving;
          if (this.copies.has(name) || size(r.share) + moving > 0) shares[name] = size(r.share) + moving;
        });
        return { state, pool: this.pool.count, shares, minted: this.minted, inTransit, consistent: missing.length === 0, missing };
      } finally {
        open();
      }
    });
  }
}
