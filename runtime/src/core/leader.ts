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
 * bank, idempotency keys, which copies exist, and how far a handoff got. A
 * restarted leader keeps its gate closed until the directory confirms its
 * epoch is current.
 *
 * An idle object must cost nothing, so a leader without copies stops its
 * timers soon after the last op and lets its host evict it.
 */
import { within } from "./clock.js";
import { ElasticError, failure, failureOf } from "./errors.js";
import { Tokens, quantity, size, type Range } from "./escrow.js";
import { EventLog, RateMeter, type ElasticEvent, type EventKind } from "./events.js";
import type { CopyReport, GossipReply } from "./copy.js";
import type { Meta } from "./envelope.js";
import { firstState } from "./create.js";
import { readonly } from "./guard.js";
import type { KeyEntry } from "./keys.js";
import { type Deps, type OpRequest, type Outcome, type Reply, type Topology, clone, names } from "./node.js";
import { decide } from "./policy.js";
import { Replica } from "./replica.js";
import type { Sig } from "./schema.js";

interface CopyRecord {
  region: string;
  /** Smoothed utilization of the copy's virtual CPU. */
  util: number;
}

/** The leader's account of one copy. It outlives the copy's place in the topology. */
interface Book {
  /** Upper bound on the tokens it holds: granted, not returned, not reported spent. */
  held: number;
  /** Tokens it has reported spent, ever. */
  spent: number;
}

/** When a copy was last heard. Both times are on this leader's clock. */
interface Contact {
  /** For the failure detector: also set when we start to listen. */
  seen: number;
  /** All its writes acknowledged before this moment are in our state. */
  through: number;
  /** It did not answer a request for tokens: do not make buyers wait for it again until then. */
  silentUntil: number;
}

interface LogEntry {
  ver: number;
  from: string;
  /** undefined: only keys. */
  delta: unknown;
  k?: KeyEntry[];
}

/** Everything a new leader needs: sent in two parts during a handoff. */
interface LeaderImage {
  state: unknown;
  ver: number;
  seq: number;
  params: unknown;
  pool: Range[];
  minted: number;
  /** With how long ago each copy was heard: clocks of two leaders do not compare. */
  copies: [string, CopyRecord & { ago: number }][];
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
  books: [string, Book][];
  spent: number;
  keys?: KeyEntry[];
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
  /** Tokens spent by escrow ops, counted by the runtime, not taken from the state. */
  spent: number;
  /**
   * True: one consistent snapshot with nothing wrong in it. The runtime has
   * checked that `pool + Σ shares + spent == minted` and that no token is in
   * two places. False: see `missing` and `problems`.
   */
  consistent: boolean;
  /** Copies that did not answer. Their sales are missing from `state` and their tokens from `shares`. */
  missing: string[];
  /** Everything else that is wrong, in words. */
  problems: string[];
}

/** Tokens a copy hands back, numbered per copy so a resend is applied once. */
export interface TokenReturn {
  seq: number;
  ranges: Range[];
}

const LOG_MAX = 4000;
/** How long the leader waits for a copy's report before calling it unreachable. */
const REPORT_TIMEOUT_MS = 2000;
/** How long a copy that did not hand back tokens is left alone. */
const SILENT_MS = 5000;
/** How much faster than a copy's clock ours may run before `escrow.leaseMs` is cut short. */
const LEASE_DRIFT = 1.1;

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
  /** Schema of the leader that sent it. */
  private preparedSig: Sig | undefined;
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
  /** Tokens spent by the leader itself, and by copies that are finished. */
  private spent = 0;
  private books = new Map<string, Book>();
  private contacts = new Map<string, Contact>();
  /** Copies being asked for tokens right now. */
  private asking = new Map<string, Promise<boolean>>();
  /** Calls with an idempotency key that are being looked up or run. */
  private answering = new Map<string, Promise<Outcome>>();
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
  /** Unlisted copies that did not answer `retire`, and when to ask again. */
  private orphans = new Map<string, { n: number; until: number }>();
  private nextCopy = 0;
  private topoVersion = 0;
  /** Last topology version the directory is known to have. -1: unknown since a restart. */
  private topoAcked = -1;
  private publishing = false;
  private events = new EventLog();
  private demand = new RateMeter();
  private exDemand = new RateMeter();
  /** Tokens wanted, by region: a new copy starts with a share to match. */
  private tokenDemand = new RateMeter();
  private lowSince: Record<string, number> = {};
  private ticking = false;
  private lastOpAt = 0;
  /** Regions where a copy is being started, and when to try again after a failure. */
  private spawning = new Map<string, number>();
  private spawnFailures = new Map<string, { n: number; until: number }>();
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
    /** A finished leader keeps only its role: the rest is its successor's, or was destroyed. */
    const live = <T>(f: () => T) => () => (this.movedTo || this.retired ? null : f());
    return {
      role: () => ({ active: this.active, retired: this.retired, movedTo: this.movedTo, handoffTo: this.handoffTo }),
      bank: live(() => ({ pool: this.pool.ranges, minted: this.minted, seq: this.seq, spent: this.spent, books: [...this.books] })),
      grants: live(() => [...this.grants]),
      returns: live(() => ({ applied: [...this.returnsApplied], floor: [...this.returnFloor] })),
      copies: live(() => ({
        // Utilization is a hint that the next gossip refreshes.
        listed: [...this.copies].map(([name, c]) => [name, c.region]),
        unlisted: [...this.unlisted],
        nextCopy: this.nextCopy,
        topoVersion: this.topoVersion,
        lastMoveAt: this.lastMoveAt,
      })),
      // Written with checkpoints only: a crash may lose the latest events.
      history: live(() => ({ params: this.params, events: this.events.all() })),
    };
  }

  /** A sealed or retired leader never serves again, so its tombstone needs no state. */
  protected base() {
    return this.movedTo || this.retired ? null : { state: this.state, ver: this.ver, keys: this.keys.entries() };
  }

  protected async recover() {
    const rec = await this.journal.load();
    if (!rec) return;
    const { role, bank, grants, returns, copies, history } = rec.sections;
    ({ active: this.active, retired: this.retired, movedTo: this.movedTo, handoffTo: this.handoffTo } = role);
    if (this.retired && this.handoffTo) void this.retireSuccessor(this.handoffTo);
    if (this.movedTo || this.retired || !this.active) return;
    const { clock } = this.deps;
    const entries = rec.entries as LogEntry[];
    this.schema.mustRead([rec.base.state, ...entries.map((e) => e.delta)], rec.sig);
    this.state = this.schema.adopt(rec.base.state, rec.sig);
    this.ver = this.logFloor = rec.base.ver;
    this.keys.load(rec.base.keys);
    for (const e of entries) {
      if (e.delta !== undefined) this.state = this.schema.join(this.state, (e.delta = this.schema.adopt(e.delta, rec.sig)));
      if (e.k) this.keys.load(e.k);
      this.ver = e.ver;
    }
    this.log = entries;
    this.pool.ranges = bank.pool;
    this.minted = bank.minted;
    this.seq = bank.seq;
    this.spent = bank.spent;
    this.books = new Map(bank.books);
    this.grants = new Map(grants);
    this.returnsApplied = new Map(returns.applied);
    this.returnFloor = new Map(returns.floor);
    this.copies = new Map(copies.listed.map(([name, region]: [string, string]) => [name, { region, util: 0 }]));
    this.unlisted = new Set(copies.unlisted);
    this.nextCopy = copies.nextCopy;
    this.topoVersion = copies.topoVersion;
    this.lastMoveAt = copies.lastMoveAt;
    this.params = history.params;
    this.events.load(history.events);
    this.event("recover", this.region, this.name.split("/").slice(-2).join("/"));
    // We do not know how long we were away: copies are heard afresh.
    for (const name of [...this.copies.keys(), ...this.unlisted]) this.contacts.set(name, { seen: clock.now(), through: -Infinity, silentUntil: 0 });
    this.stayUp();
    for (const name of this.unlisted) void this.abandon(name);

    // Re-fence before serving anything, in the background so that a `retire`
    // can still get in while the directory is unreachable.
    const open = this.closeGate();
    const to = this.handoffTo;
    void this.locked(() => (to ? this.finishHandoff(to, null, open) : this.refence().finally(open))).catch(() => {});
  }

  /**
   * Ask the directory whether this epoch is still the current one; retire if
   * not. Sending the topology we last published is enough: if the directory
   * has it already, nothing is written, so waking a cold object stays cheap.
   */
  private async refence() {
    for (let n = 0; !this.retired; n++) {
      try {
        return await this.pushTopology();
      } catch {
        await this.backoff(n);
      }
    }
  }

  // ---- messages ------------------------------------------------------------

  protected async dispatch(method: string, args: any, meta: Meta): Promise<unknown> {
    if (this.movedTo && method !== "prepare" && method !== "activate") return this.passOn(method, args, meta);
    switch (method) {
      case "init": return this.init(args);
      case "op": return this.op(args, meta);
      case "sequence": return this.sequence(args, meta);
      case "gossip": return this.gossip(args, meta);
      case "borrow": return this.borrow(args, meta);
      case "stats": return this.stats();
      case "audit": return this.audit(args, meta);
      case "moveTo": await this.locked(() => this.handoff(args.region)); return { ok: true, leader: this.movedTo ?? this.name };
      case "prepare": return this.prepare(args, meta);
      case "activate": return this.activate(args, meta);
      case "retire": return this.retire();
      case "logEvent": this.event(args.kind, args.region, args.detail); return { ok: true };
      default: throw new Error(`leader: unknown method ${method}`);
    }
  }

  /** Sealed: the successor answers. Its reply names it, and routers learn the rest from it. */
  private async passOn(method: string, args: unknown, meta: Meta): Promise<unknown> {
    const { config } = this.deps;
    const slow = method === "op" || method === "sequence" || method === "audit" || method === "moveTo";
    try {
      return await this.send(this.movedTo!, method, args, { ms: slow ? config.opTimeoutMs : config.rpcTimeoutMs, sig: meta.s });
    } catch (e) {
      if (method === "op") return failureOf(e);
      throw e;
    }
  }

  /** Run timers: there is work, or there soon may be. */
  private stayUp() {
    this.lastOpAt = this.deps.clock.now();
    if (this.ticking) return;
    this.ticking = true;
    this.lastControl = this.lastTickAt = this.lastOpAt;
    this.keepTicking();
  }

  private alarmed = false;
  private owes(): boolean {
    return this.copies.size > 0 || this.handoffTo !== null || (this.topoAcked >= 0 && this.topoAcked < this.topoVersion);
  }

  /** If we vanish, the next message rebuilds us. The host needs to wake us only for what nobody would ask about. */
  private keepTicking() {
    this.alarmed = this.owes();
    this.deps.setTick(this.deps.config.gossipMs, this.alarmed);
  }

  /** Stop every timer if nothing needs them. */
  private maybeSleep(now: number): boolean {
    const idle = now - this.lastOpAt >= this.deps.config.sleepAfterMs;
    if (!idle || this.copies.size || this.starting.size || this.inflight || this.gate || this.topoAcked < this.topoVersion) return false;
    this.ticking = false;
    this.demand.load({});
    this.exDemand.load({});
    this.tokenDemand.load({});
    this.lowSince = {};
    this.deps.setTick(null);
    return true;
  }

  // ---- lifecycle -----------------------------------------------------------

  private async init(m: { params: unknown }) {
    const { clock } = this.deps;
    if (this.active || this.retired || this.minted > 0 || this.preparedVer >= 0) return { ok: true }; // idempotent: never mint twice
    const { delta, total } = firstState(this.schema, m.params);
    this.params = m.params;
    if (delta !== undefined) this.applyDelta(delta, this.name);
    if (total) this.mint(total);
    this.active = true;
    this.topoAcked = 0;
    this.journal.checkpoint();
    this.lastControl = this.lastTickAt = this.lastMoveAt = clock.now();
    this.event("reset", this.region, `epoch ${this.epoch}`);
    this.stayUp();
    await this.publishTopology();
    return { ok: true };
  }

  private async retire() {
    if (this.retired) return { ok: true };
    this.retired = true;
    this.journal.tombstone(); // outlives everything the epoch wrote
    if (!this.handoffTo) this.deps.setTick(null);
    // One try each, and nobody waits: a copy that misses it is told by the answer to its next gossip.
    for (const c of [...this.copies.keys(), ...this.unlisted]) void this.send(c, "retire").catch(() => {});
    this.copies.clear();
    return { ok: true };
  }

  /**
   * Wait while a handoff is pausing this leader, then count the op as in
   * flight so the handoff can wait for it to finish.
   */
  private async enter(): Promise<boolean> {
    if (this.gate) {
      // Nothing has run yet, so say so instead of keeping callers for ever.
      const { clock, config } = this.deps;
      const until = clock.now() + config.rpcTimeoutMs;
      while (this.gate) {
        await within(clock, Math.max(0, until - clock.now()), this.gate, "gate").catch(() => {
          throw new ElasticError("unreachable", "the leader is moving or restarting");
        });
      }
    }
    if (this.movedTo || this.retired || !this.active) return false;
    this.inflight++;
    return true;
  }

  private leave() {
    this.inflight--;
  }

  /** Run `fn` as an in-flight op, or forward it if the leader was sealed meanwhile. */
  private async guarded<T>(method: string, args: unknown, meta: Meta, fn: () => Promise<T>): Promise<T> {
    if (!(await this.enter())) {
      if (this.movedTo) return this.passOn(method, args, meta) as Promise<T>;
      // To a copy "retired" means "your epoch is over", so say it only if it is.
      if (!this.retired && method !== "op") throw new Error(`leader ${this.name} is not active`);
      return failure("retired", "no") as T;
    }
    try {
      return await fn();
    } finally {
      this.leave();
    }
  }

  // ---- ops -----------------------------------------------------------------

  async op(req: OpRequest, meta: Meta = {}): Promise<Reply> {
    try {
      return this.hint(await this.guarded("op", req, meta, async () => this.keyed(req)), req);
    } catch (e) {
      return failureOf(e);
    }
  }

  /**
   * A call with an idempotency key runs at most once. The leader knows every
   * key it ran and every key gossip brought. If the key may have been sent
   * before (`first` is not set), a copy may also have run it and not said so
   * yet: ask them all, and have them promise not to run it later. Exclusive
   * ops run nowhere else, so nobody needs to be asked.
   */
  private keyed(req: OpRequest): Promise<Outcome> | Outcome {
    if (req.key === undefined || this.deps.def.classOf(req.op) === "read") return this.run(req);
    const rec = this.answered(req);
    if (rec) return this.replay(rec, req);
    const key = req.key;
    const under = this.answering.get(key);
    if (under) return under.then((out) => this.answered(req) ? this.replay(this.answered(req)!, req) : out);
    const p = (async () => {
      const missing = req.first || this.deps.def.classOf(req.op) === "exclusive" ? [] : await this.seekKey(key, req.op);
      const found = this.answered(req);
      if (found) return this.replay(found, req);
      if (missing.length) return failure("unreachable", "unknown", `cannot tell whether this key already ran: no answer from ${missing.join(", ")}`, true);
      return this.run(req);
    })().finally(() => this.answering.delete(key));
    this.answering.set(key, p);
    return p;
  }

  /** Collect the answer for `key` from the copies, if one has it. Returns the copies that did not reply. */
  private async seekKey(key: string, op: string): Promise<string[]> {
    const missing: string[] = [];
    await Promise.all(
      this.everyCopy().map(async (name) => {
        const r = await this.ask<{ out: Outcome | null; op: string; a?: string }>(name, "seek", { key, op });
        if (!r) missing.push(name);
        else if (r.out) this.addKeys([[key, { op: r.op, at: 0, out: r.out, a: r.a }]], name);
      }),
    );
    return missing;
  }

  /** Remember keys that ran on a copy. */
  private addKeys(keys: KeyEntry[], from: string, delta?: unknown) {
    const now = this.deps.clock.now();
    const fresh = keys.filter(([k, r]) => r.out && !this.keys.get(k, now));
    if (delta === undefined && !fresh.length) return;
    this.applyDelta(delta, from, fresh.map(([k, r]) => [k, this.keys.set(k, r, now)]));
  }

  private async run(req: OpRequest): Promise<Outcome> {
    const { def, config } = this.deps;
    const cls = def.classOf(req.op);
    if (cls === undefined) return failure("unknown_op", "no", `unknown op ${req.op}`);
    if (!(await this.cpu.run(config.cpuMs[cls], () => true))) return failure("overloaded", "no");
    this.stayUp();
    this.load.add(req.origin);
    switch (cls) {
      case "read": return this.serveRead(req);
      case "merge": return this.serveMerge(req);
      case "exclusive": {
        if (def.fresh?.includes(req.op)) {
          const missing = await this.pull();
          if (missing.length > 0) return failure("unreachable", "no", `${req.op} did not run: no fresh state from ${missing.join(", ")}`);
        }
        return this.runExclusive(req);
      }
      case "escrow": {
        const n = this.tokensFor(req);
        if (typeof n !== "number") return n;
        this.tokenDemand.add(req.origin, n);
        const silent = await this.gather(n, null);
        if (this.pool.count >= n) return this.spendEscrow(req, this.pool, n, () => ((this.spent += n), this.journal.mark("bank")));
        // "Sold out" is an answer about the whole object: give it only if everybody was asked.
        if (silent.length) return failure("unreachable", "no", `${silent.join(", ")} may hold tokens and did not answer`);
        return this.exhausted(req);
      }
    }
  }

  /** Exclusive ops run synchronously, so each one sees exactly the ops ordered before it. */
  private runExclusive(req: OpRequest): Outcome {
    this.exDemand.add(req.origin);
    const seq = this.seq + 1;
    let minted = 0;
    let open = true;
    return this.transact(
      req,
      () => {
        try {
          const r = this.deps.def.exclusive![req.op]!(readonly(this.state), req.args, {
            ...this.ctx(req),
            seq,
            mint: (n) => {
              if (!open) throw new Error("mint was called after the method returned");
              minted = quantity(minted + quantity(n, "mint", 0), "the total minted", 0, Number.MAX_SAFE_INTEGER - this.minted);
            },
          });
          return { result: r && { result: r.result, seq }, delta: r?.delta };
        } finally {
          open = false;
        }
      },
      () => {
        this.seq = seq;
        this.journal.mark("bank");
        if (minted) this.mint(minted);
      },
    );
  }

  /**
   * Continuation shipping in its simplest form: a list of steps that must run
   * in order is sent here once, instead of paying one WAN round trip per step.
   */
  private async sequence(m: { steps: { op: string; args: unknown; key?: string }[]; origin: string }, meta: Meta) {
    const out: Outcome[] = [];
    for (const s of m.steps) out.push(await this.op({ op: s.op, args: s.args, key: s.key, origin: m.origin }, meta));
    return out;
  }

  private mint(n: number) {
    this.pool.add([this.minted, this.minted + n]);
    this.minted += n;
    this.journal.mark("bank");
  }

  protected age() {
    return { sync: 0, stale: this.behind(null) };
  }

  /** How long ago the copy we know least about (`except` aside) last told us everything it had. */
  private behind(except: string | null): number {
    let through = Infinity;
    // A copy without a contact never served anybody.
    for (const name of this.everyCopy()) if (name !== except) through = Math.min(through, this.contacts.get(name)?.through ?? Infinity);
    return through === Infinity ? 0 : Math.max(0, this.deps.clock.now() - through);
  }

  /** Copies that may hold writes or tokens: listed ones, and retired ones that have not finished. */
  private everyCopy(): string[] {
    return [...this.copies.keys(), ...[...this.unlisted].filter((n) => !this.starting.has(n))];
  }

  protected applyDelta(delta: unknown, from: string, keys?: KeyEntry[]): void {
    if (delta !== undefined) this.joinState(delta);
    const entry: LogEntry = { ver: ++this.ver, from, delta, ...(keys?.length && { k: keys }) };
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
    if (n) this.book(from).held -= n;
    if (min > old) {
      this.returnFloor.set(from, min);
      this.journal.markSoft("returns"); // lost: the applied seqs are still listed
    }
    return n;
  }

  private book(name: string): Book {
    let b = this.books.get(name);
    if (!b) this.books.set(name, (b = { held: 0, spent: 0 }));
    return b;
  }

  /** `total` is cumulative, so a late or repeated message changes nothing. */
  private noteSpent(from: string, total: number) {
    const b = this.book(from);
    if (!(total > b.spent)) return;
    b.held -= total - b.spent;
    b.spent = total;
    this.journal.markSoft("bank"); // lost: the copy says it again
  }

  /** The copy is retired and empty: take back a grant it never received, and forget it. */
  private forget(from: string, borrowSeq: number) {
    this.spent += this.books.get(from)?.spent ?? 0;
    this.books.delete(from);
    this.contacts.delete(from);
    const g = this.grants.get(from);
    if (g && g.seq > borrowSeq) this.pool.addAll(g.ranges);
    this.grants.delete(from);
    this.returnsApplied.delete(from);
    this.returnFloor.delete(from);
    this.unlisted.delete(from);
    for (const s of ["bank", "grants", "returns", "copies"]) this.journal.mark(s);
  }

  // ---- gossip --------------------------------------------------------------

  private gossip(
    m: {
      from: string;
      region: string;
      sinceVer: number;
      topoVer?: number;
      delta?: unknown;
      keys?: KeyEntry[];
      returns?: TokenReturn[];
      returnFloor?: number;
      /** Tokens the copy has spent, ever. */
      spent?: number;
      /** The copy is retired and this message holds everything it had left. */
      final?: boolean;
      borrowSeq?: number;
      load?: Record<string, number>;
      util?: number;
      /**
       * The `at` of our last reply, and how long the copy had it when it sent
       * this. Their sum is a moment on our own clock before the message left.
       */
      echo?: { leader: string; at: number; held: number };
    },
    meta: Meta,
  ): Promise<GossipReply> {
    return this.guarded("gossip", m, meta, async () => {
      await this.cpu.run(this.deps.config.cpuMs.gossip, () => true);
      // Acknowledging a delta we would garble loses writes a client was told are safe.
      const refused = this.takeDelta(m.delta, m.keys ?? [], m.from, meta.s);
      const rec = this.copies.get(m.from);
      if (rec || this.unlisted.has(m.from)) {
        const c = this.contacts.get(m.from) ?? { seen: 0, through: -Infinity, silentUntil: 0 };
        this.contacts.set(m.from, c);
        c.seen = this.deps.clock.now();
        c.silentUntil = 0;
        if (!refused && m.echo?.leader === this.name) c.through = Math.max(c.through, m.echo.at + m.echo.held);
        if (m.returns) this.applyReturns(m.from, m.returns, m.returnFloor);
        if (m.spent !== undefined) this.noteSpent(m.from, m.spent);
        if (m.final && !rec && !refused) this.forget(m.from, m.borrowSeq ?? 0);
      }
      if (m.load) this.demand.addAll(m.load);
      if (rec && m.util !== undefined) rec.util = 0.7 * rec.util + 0.3 * m.util;

      const reply: GossipReply = { ver: this.ver, at: this.deps.clock.now(), leader: this.name, sig: this.schema.sig, age: this.behind(m.from) };
      if (refused) reply.refused = refused;
      if (!rec && !this.starting.has(m.from)) reply.retire = true;
      if (m.topoVer !== undefined && m.topoVer < this.topoVersion) reply.topo = this.topology();
      if (m.sinceVer >= this.logFloor) {
        // Delta-state reply: join every entry this copy has not seen (skip its own).
        let acc: unknown = null;
        for (let i = this.log.length - 1; i >= 0 && this.log[i]!.ver > m.sinceVer; i--) {
          const e = this.log[i]!;
          if (e.from !== m.from && e.delta !== undefined) acc = this.schema.join(acc ?? this.deps.def.state(), e.delta);
        }
        if (acc) reply.delta = acc;
      } else {
        reply.snapshot = this.state; // too far behind the log: send everything
      }
      return reply;
    });
  }

  /** Join what a copy sent. Returns why not, if this node cannot do it without loss. */
  private takeDelta(delta: unknown, keys: KeyEntry[], from: string, sig: Sig | undefined): string | null {
    if (delta === undefined || delta === null) return this.addKeys(keys, from), null;
    const why = this.schema.refuses(delta, sig);
    if (why) return why;
    let own: unknown;
    try {
      own = this.schema.adopt(delta, sig);
      this.schema.check(own);
    } catch (e) {
      return `the delta cannot be joined: ${e}`;
    }
    this.addKeys(keys, from, own);
    return null;
  }

  // ---- escrow bank ---------------------------------------------------------

  private borrow(m: { seq: number; from: string; region: string; want: number; need?: number }, meta: Meta) {
    return this.guarded("borrow", m, meta, async () => {
      const again = () => this.repeatedBorrow(m.from, m.seq);
      const seen = again();
      if (seen) return seen;
      const want = quantity(m.want, "borrow");
      const need = quantity(m.need ?? 0, "borrow: need", 0);
      await this.cpu.run(this.deps.config.cpuMs.exclusive, () => true);
      const silent = await this.gather(Math.max(1, need), m.from);
      const raced = again(); // a retry of the same request may have overtaken this one
      if (raced) return raced;
      // An order that is waiting is served whole or not at all: a partial grant
      // would only strand units there. Beyond that, never hand out more than
      // half of what is left, so the tail is shared.
      const left = this.pool.count;
      const give = left < need ? 0 : Math.max(need, Math.min(want, Math.ceil(left / 2)));
      const ranges = this.pool.split(give);
      if (give > 0) {
        this.grants.set(m.from, { seq: m.seq, ranges });
        this.book(m.from).held += give;
        this.journal.mark("grants");
        this.journal.mark("bank");
        this.event("borrow", m.region, `${give} tokens to ${m.from.split("/").slice(-2).join("/")}`);
      }
      // A borrow is the exclusive part of escrow ops: weight it by the tokens it
      // carries (≈ that region's buys), not by how often a small region asks.
      this.exDemand.add(m.region, give);
      this.tokenDemand.add(m.region, give);
      const missing = give === 0 && silent.length ? `${silent.join(", ")} may hold some and did not answer` : undefined;
      return { ranges, exhausted: left === 0 && !missing, leader: this.name, missing, short: left < need };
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

  /**
   * Get `need` tokens into the pool: first ask copies for half of what they
   * hold, then for everything. Goes on as soon as enough has arrived, and
   * never waits longer than `releaseTimeoutMs` for a copy that is cut off.
   * Returns the copies that may still sell tokens and did not answer.
   */
  private async gather(need: number, except: string | null): Promise<string[]> {
    const { clock } = this.deps;
    let silent: string[] = [];
    for (let round = 0; round < 3 && this.pool.count < need; round++) {
      const holders = [...this.books].filter(([n, b]) => n !== except && b.held > 0 && !this.lapsed(n)).map(([n]) => n);
      silent = holders.filter((n) => (this.contacts.get(n)?.silentUntil ?? 0) > clock.now());
      const asked = holders.filter((n) => !silent.includes(n));
      if (asked.length === 0) break;
      await new Promise<void>((enough) => {
        let waiting = asked.length;
        for (const n of asked) {
          void this.askForTokens(n, round === 0 ? 0.5 : 1).then((ok) => {
            if (!ok) silent.push(n);
            if (--waiting === 0 || this.pool.count >= need) enough();
          });
        }
      });
    }
    return silent;
  }

  /** With `escrow.leaseMs`: this copy has stopped selling by now, so its tokens cannot be sold unless it comes back. */
  private lapsed(name: string): boolean {
    const { leaseMs } = this.deps.config.escrow;
    const seen = this.contacts.get(name)?.seen;
    return leaseMs > 0 && seen !== undefined && this.deps.clock.now() - seen > leaseMs * LEASE_DRIFT;
  }

  /** False if the copy did not answer in time. What it gave back then arrives with its next gossip. */
  private askForTokens(name: string, fraction: number): Promise<boolean> {
    let p = this.asking.get(name);
    if (!p) {
      const reply = this.send<{ back: TokenReturn | null; earlier?: TokenReturn[]; spent: number }>(name, "release", { fraction }, { ms: this.deps.config.releaseTimeoutMs });
      p = reply
        .then(
          (r) => {
            // Skip it if the copy has drained since: its last gossip carried this return too.
            if (!this.books.has(name) || !this.active) return true;
            const got = this.applyReturns(name, [...(r.earlier ?? []), ...(r.back ? [r.back] : [])]);
            this.noteSpent(name, r.spent);
            if (got > 0) this.event("reclaim", this.region, `${got} tokens from ${name.split("/").slice(-2).join("/")}`);
            return true;
          },
          () => {
            const now = this.deps.clock.now();
            // Without a contact it was never listed, so it has no writes to wait for.
            const c = this.contacts.get(name) ?? { seen: now, through: Infinity, silentUntil: 0 };
            c.silentUntil = now + SILENT_MS;
            if (this.books.has(name)) this.contacts.set(name, c);
            return false;
          },
        )
        .finally(() => this.asking.delete(name));
      this.asking.set(name, p);
    }
    return p;
  }

  // ---- control loop ---------------------------------------------------------

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn);
    this.lock = run.catch(() => {});
    return run;
  }

  async tick(): Promise<void> {
    const { clock, config } = this.deps;
    const now = clock.now();
    if (!this.active || this.movedTo || this.retired) return;
    // Resend a topology the directory has not acknowledged (REVIEW.md #9).
    if (this.topoAcked < this.topoVersion && !this.publishing && !this.gate) void this.pushTopology().catch(() => {});
    if (this.maybeSleep(now)) return;
    if (this.alarmed !== this.owes()) this.keepTicking();
    if (now - this.lastControl < config.controlMs) return;
    this.lastControl = now;
    await this.locked(() => (this.active && !this.movedTo && !this.retired ? this.control(now) : Promise.resolve()));
  }

  private async control(now: number) {
    const { config, latency } = this.deps;
    const elapsed = now - this.lastTickAt;
    this.lastTickAt = now;
    this.demand.addAll(this.load.drain());
    const demand = this.demand.tick(elapsed);
    const exDemand = this.exDemand.tick(elapsed);
    this.tokenDemand.tick(elapsed);
    for (const r of latency.regions) {
      const low = (demand[r] ?? 0) < config.spawnOpsPerSec / 2;
      if (!low) delete this.lowSince[r];
      else this.lowSince[r] ??= now;
    }
    // A copy that stopped talking would stay in the routing table for ever.
    // Unlist it; its tokens stay on the books until it is back.
    const deadline = Math.max(config.copyDeadMs, 5 * config.idleGossipMs);
    for (const name of [...this.copies.keys()]) {
      if (now - (this.contacts.get(name)?.seen ?? now) <= deadline) continue;
      this.event("warn", names.regionOf(name), `no contact with ${name.split("/").slice(-2).join("/")}`);
      this.retireCopy(name);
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
    for (const name of d.retire) this.retireCopy(name);
    for (const [name, o] of this.orphans) {
      if (!this.unlisted.has(name)) this.orphans.delete(name);
      else if (now >= o.until) void this.abandon(name);
    }
    // In the background: a region that does not answer must not hold up the others.
    for (const r of d.spawn) this.spawnSoon(r, now);
    // A move strands copies that are just being started, so let those finish, but not for ever.
    const starting = [...this.spawning.values()].some((t) => now - t < config.rpcTimeoutMs);
    if (d.moveLeaderTo && !starting) await this.handoff(d.moveLeaderTo);
  }

  /** Start a copy for the policy: one at a time per region, less and less often if it fails. */
  private spawnSoon(region: string, now: number) {
    if (this.spawning.has(region) || now < (this.spawnFailures.get(region)?.until ?? 0)) return;
    this.spawning.set(region, now);
    void this.spawnCopy(region)
      .then(
        () => void this.spawnFailures.delete(region),
        () => {
          const n = (this.spawnFailures.get(region)?.n ?? 0) + 1;
          this.spawnFailures.set(region, { n, until: this.deps.clock.now() + Math.min(60_000, 1000 * 2 ** n) });
        },
      )
      .finally(() => this.spawning.delete(region));
  }

  /** Create a copy: it gets a full snapshot first and is listed only once ready. */
  async spawnCopy(region: string): Promise<string> {
    const name = names.copy(this.obj, this.epoch, region, this.nextCopy++);
    const short = name.split("/").slice(-2).join("/");
    const share = (this.tokenDemand.rates[region] ?? 0) / (1 + [...this.copies.values()].filter((c) => c.region === region).length);
    // Durable before the message leaves, so a restart never reuses the name
    // and still knows the copy may exist. If it was never listed, its first
    // gossip tells it to retire.
    this.unlisted.add(name);
    this.starting.add(name);
    this.journal.mark("copies");
    try {
      await this.retrying(name, "init", { leader: this.name, snapshot: this.state, ver: this.ver, at: this.deps.clock.now(), tokensPerSec: share });
      while (this.gate) await this.gate; // a handoff counts copies before it sends the list
      if (!this.active || this.movedTo || this.retired) throw new Error("no longer the leader"); // its first gossip retires it
      this.unlisted.delete(name);
      this.copies.set(name, { region, util: 0 });
      if (!this.contacts.has(name)) this.contacts.set(name, { seen: this.deps.clock.now(), through: this.deps.clock.now(), silentUntil: 0 });
      this.journal.mark("copies");
    } catch (e) {
      this.event("warn", region, `could not start ${short}: ${e}`);
      void this.abandon(name);
      throw e;
    } finally {
      this.starting.delete(name);
    }
    this.event("spawn", region, short);
    await this.publishTopology();
    return name;
  }

  /**
   * A copy that may or may not have started: stop it, and forget it if it never
   * did. If it did, its first gossip tells it to retire. If it did not, nobody
   * will ever hear from it, so `control` asks again.
   */
  private async abandon(name: string) {
    const n = (this.orphans.get(name)?.n ?? 0) + 1;
    this.orphans.set(name, { n, until: Infinity });
    try {
      const r = await this.send<{ blank?: boolean }>(name, "retire");
      if (r.blank && this.unlisted.has(name)) this.forget(name, 0);
      this.orphans.delete(name);
    } catch {
      this.orphans.set(name, { n, until: this.deps.clock.now() + Math.min(60_000, 1000 * 2 ** n) });
    }
  }

  /** Send an idempotent message up to 3 times. */
  private async retrying(to: string, method: string, args?: unknown): Promise<void> {
    const once = clone(args); // later attempts must say the same as the first
    for (let n = 0; ; n++) {
      try {
        return void (await this.send(to, method, once));
      } catch (e) {
        if (n >= 2 || this.retired || this.movedTo) throw e;
        await this.backoff(n);
      }
    }
  }

  /**
   * Unlist a copy first (routers stop sending), then let it drain and return
   * its tokens. If every `retire` is lost, the reply to its next gossip says so.
   */
  retireCopy(name: string): void {
    const rec = this.copies.get(name);
    if (!rec) return;
    this.copies.delete(name);
    this.unlisted.add(name);
    this.journal.mark("copies");
    this.event("retire", rec.region, name.split("/").slice(-2).join("/"));
    void this.publishTopology().then(() => this.send(name, "retire")).catch(() => {});
  }

  private event(kind: EventKind, region: string, detail: string) {
    this.events.push({ t: this.deps.clock.now(), kind, region, detail });
  }

  protected topology(): Topology {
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
      const r = await this.send<{ ok: boolean; current?: Topology }>(dir, "setTopology", t);
      // Rejected by a newer epoch: a reset happened and its `retire` has not reached us.
      if (!r.ok && r.current && r.current.epoch > this.epoch) await this.retire();
      else this.topoAcked = Math.max(this.topoAcked, t.version);
    } finally {
      this.publishing = false;
    }
  }

  // ---- handoff -------------------------------------------------------------

  /** What the next leader's clock said when it answered `prepare`, and when we heard it. */
  private theirClock: { at: number; got: number } | null = null;
  /** A moment on the next leader's clock that is certainly over: it puts the ages in the image on that clock. */
  private taken = () => this.theirClock && this.theirClock.at + this.deps.clock.now() - this.theirClock.got;

  private image(): LeaderImage {
    const now = this.deps.clock.now();
    return {
      state: this.schema.sparse(this.state),
      ver: this.ver,
      seq: this.seq,
      params: this.params,
      pool: this.pool.ranges,
      minted: this.minted,
      copies: [...this.copies].map(([name, c]) => [name, { ...c, ago: now - (this.contacts.get(name)?.through ?? -Infinity) }]),
      nextCopy: this.nextCopy,
      topoVersion: this.topoVersion,
      events: this.events.all(),
      demand: this.demand.snapshot(),
      exDemand: this.exDemand.snapshot(),
      lastMoveAt: this.lastMoveAt,
      grants: [...this.grants],
      returnsApplied: [...this.returnsApplied],
      returnFloor: [...this.returnFloor],
      unlisted: [...this.unlisted],
      books: [...this.books],
      spent: this.spent,
      keys: this.keys.entries(),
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
    const { clock } = this.deps;
    const next = names.leader(this.obj, this.epoch, region, this.gen + 1);

    const pre = clone(this.image());
    const r = await this.send<{ ok: boolean; refused?: string; at?: number }>(next, "prepare", pre);
    if (!r.ok) {
      this.lastMoveAt = clock.now(); // do not ask again at once
      this.event("warn", region, `the new leader refused the state: ${r.refused}`);
      throw new ElasticError("version", `${next} cannot take over: ${r.refused}`);
    }
    this.theirClock = r.at === undefined ? null : { at: r.at, got: clock.now() };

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
    const { clock } = this.deps;
    const full = () => clone({ image: this.image(), tail: [] as LogEntry[], base: this.ver, taken: this.taken() });
    let msg = tail ? clone({ image: { ...this.image(), state: undefined, keys: undefined }, tail: tail.log, base: tail.base, taken: this.taken() }) : full();
    for (let n = 0; ; n++) {
      if (this.retired) {
        open();
        return this.retireSuccessor(next);
      }
      try {
        const r = await this.send<{ ok: boolean; need?: string }>(next, "activate", msg);
        if (r.ok) break;
        // It restarted and lost the pre-copy, or came back with code too old
        // to take over; then only a newer deploy can finish the move.
        this.theirClock = null;
        msg = full();
        if (r.need !== "state") await this.backoff(n);
      } catch {
        await this.backoff(n);
      }
    }
    const retired = this.retired;
    this.movedTo = next;
    this.active = false;
    if (!retired) this.handoffTo = null;
    this.ticking = false;
    this.journal.tombstone(); // it only forwards from now on
    this.deps.setTick(null);
    open();
    // A reset that arrived during the activate call retired us but not the
    // successor: pass it on (later messages are forwarded anyway).
    if (retired) return this.retireSuccessor(next);
    const pauseMs = clock.now() - pausedAt;
    // The new leader owns the event log now; record the move there.
    await this.send(next, "logEvent", {
      kind: "leader_move",
      region: names.regionOf(next),
      detail: `${this.region} → ${names.regionOf(next)}, paused ${pauseMs.toFixed(0)} ms`,
    }).catch(() => {});
  }

  /** This epoch was reset mid-handoff: make sure the successor stops, however long that takes. */
  private async retireSuccessor(next: string) {
    this.deps.setTick(this.deps.config.idleGossipMs); // so the host wakes us if we restart first
    for (let n = 0; ; n++) {
      try {
        await this.send(next, "retire");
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

  private prepare(img: LeaderImage, meta: Meta) {
    // A late duplicate must not touch a leader that has started (or finished).
    if (this.active || this.retired || this.movedTo) return { ok: true };
    const refused = this.schema.refuses(img.state, meta.s);
    if (refused) return { ok: false, refused };
    this.state = this.schema.adopt(img.state, meta.s);
    this.keys.load(img.keys ?? [], this.deps.clock.now());
    this.ver = this.preparedVer = img.ver;
    this.preparedSig = meta.s;
    return { ok: true, at: this.deps.clock.now() };
  }

  private async activate(m: { image: LeaderImage; tail: LogEntry[]; base: number; taken?: number | null }, meta: Meta) {
    const { clock } = this.deps;
    if (this.active || this.retired || this.movedTo) return { ok: true }; // a retried activate
    const img = m.image;
    // The tail only makes sense on top of the pre-copy it was cut from.
    if (img.state === undefined && (this.preparedVer !== m.base || (this.preparedSig?.v ?? 0) !== (meta.s?.v ?? 0))) return { ok: false, need: "state" };
    for (const x of [img.state, ...m.tail.map((e) => e.delta)]) {
      const refused = this.schema.refuses(x, meta.s);
      if (refused) return { ok: false, refused };
    }
    const now = clock.now();
    if (img.state !== undefined) this.state = this.schema.adopt(img.state, meta.s);
    if (img.keys) this.keys.load(img.keys, now);
    for (const e of m.tail) {
      if (e.delta !== undefined) this.state = this.schema.join(this.state, (e.delta = this.schema.adopt(e.delta, meta.s)));
      if (e.k) this.keys.load(e.k, now);
    }
    this.log = m.tail;
    // Copies that synced before `base` must get a snapshot: this log starts there.
    this.logFloor = m.base;
    this.ver = img.ver;
    this.seq = img.seq;
    this.params = img.params;
    this.pool.ranges = [];
    this.pool.addAll(img.pool);
    this.minted = img.minted;
    this.spent = img.spent;
    this.books = new Map(img.books);
    this.copies = new Map(img.copies.map(([name, { region, util }]) => [name, { region, util }]));
    this.unlisted = new Set(img.unlisted);
    for (const [name, c] of img.copies) this.contacts.set(name, { seen: now, through: (m.taken ?? -Infinity) - c.ago, silentUntil: 0 });
    for (const name of img.unlisted) this.contacts.set(name, { seen: now, through: -Infinity, silentUntil: 0 });
    this.nextCopy = img.nextCopy;
    this.topoVersion = img.topoVersion;
    this.events.load(img.events);
    this.demand.load(img.demand);
    this.exDemand.load(img.exDemand);
    this.lastMoveAt = now;
    this.grants = new Map(img.grants);
    this.returnsApplied = new Map(img.returnsApplied);
    this.returnFloor = new Map(img.returnFloor);
    this.active = true;
    this.journal.checkpoint();
    this.topoVersion++;
    this.topoAcked = 0;
    this.stayUp();
    for (const name of this.unlisted) void this.abandon(name);
    // The old leader is paused until we answer, so answer first. Until the
    // directory hears of us, the old one forwards, and `tick` resends this.
    void this.pushTopology().catch(() => {});
    return { ok: true };
  }

  // ---- stats ---------------------------------------------------------------

  private stats() {
    const copies: Record<string, number> = {};
    const shares: Record<string, number> = {};
    for (const r of this.deps.latency.regions) copies[r] = 0;
    for (const c of this.copies.values()) {
      copies[c.region] = (copies[c.region] ?? 0) + 1;
    }
    for (const [name, b] of this.books) shares[names.regionOf(name)] = (shares[names.regionOf(name)] ?? 0) + Math.max(0, b.held);
    return {
      leader: this.name,
      leaderRegion: this.region,
      epoch: this.epoch,
      copies,
      shares,
      pool: this.pool.count,
      minted: this.minted,
      spent: this.spent + [...this.books.values()].reduce((n, b) => n + b.spent, 0),
      /** Tokens (at most) of copies whose `escrow.leaseMs` has run out. */
      lapsed: [...this.books].reduce((n, [name, b]) => n + (this.lapsed(name) ? Math.max(0, b.held) : 0), 0),
      asleep: !this.ticking,
      keys: { held: this.keys.size, evicted: this.keys.evicted },
      demand: this.demand.snapshot(),
      exclusiveDemand: this.exDemand.snapshot(),
      summary: this.deps.def.summary?.(this.state) ?? {},
      events: this.events.recent(50),
      storage: { ...this.journal.stats },
    };
  }

  // ---- looking at every copy -------------------------------------------------

  /** Ask one copy something, for at most `REPORT_TIMEOUT_MS`. Null if it stays unreachable. */
  private async ask<T>(name: string, method: string, args?: unknown): Promise<T | null> {
    const { clock } = this.deps;
    const until = clock.now() + REPORT_TIMEOUT_MS;
    for (let n = 0; clock.now() < until; n++) {
      try {
        return await this.send<T>(name, method, args, { ms: until - clock.now() });
      } catch {
        if (n >= 3) break;
        await this.backoff(n);
      }
    }
    return null;
  }

  /**
   * Fetch and join every copy's unsent deltas. Afterwards the leader's state
   * includes every merge and escrow op acknowledged before the call. Returns
   * the copies that could not be reached, or whose writes we cannot read.
   */
  private async pull(): Promise<string[]> {
    const missing: string[] = [];
    await Promise.all(
      this.everyCopy().map(async (name) => {
        const r = await this.ask<CopyReport>(name, "report");
        if (!r || this.takeDelta(r.delta, r.keys, name, r.sig)) missing.push(name);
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
  private audit(args: unknown, meta: Meta): Promise<Audit> {
    return this.locked(async () => {
      while (this.gate) await this.gate;
      if (this.movedTo) return this.passOn("audit", args, meta) as Promise<Audit>;
      if (!this.active || this.retired) throw new ElasticError("retired", `${this.name} does not lead`);
      const open = this.closeGate();
      try {
        while (this.inflight > 0) await this.deps.clock.sleep(1);
        // A buyer may have gone on before every copy it asked had answered.
        while (this.asking.size) await Promise.all(this.asking.values());
        let state = this.schema.join(this.deps.def.state(), clone(this.state));
        const shares: Record<string, number> = {};
        const missing: string[] = [];
        const problems: string[] = [];
        const everywhere: [Range, string][] = this.pool.ranges.map((r) => [r, "the pool"]);
        let inTransit = 0;
        let spent = this.spent;
        if (this.damage) problems.push(this.damage);
        // A copy that is being started serves nobody yet, but it may have borrowed.
        const holders = [...this.everyCopy(), ...[...this.starting].filter((n) => this.books.has(n))];
        const reports = await Promise.all(holders.map((name) => this.ask<CopyReport>(name, "report")));
        holders.forEach((name, i) => {
          const r = reports[i];
          if (!r) return void missing.push(name);
          if (r.damage) problems.push(`${name}: ${r.damage}`);
          if (r.delta !== undefined) {
            const refused = this.schema.refuses(r.delta, r.sig);
            if (refused) problems.push(`${name} holds writes that the leader cannot read: ${refused}`);
            else state = this.schema.join(state, this.schema.adopt(r.delta, r.sig));
          }
          const applied = this.returnsApplied.get(name) ?? [];
          const floor = this.returnFloor.get(name) ?? 0;
          const back = r.returning.filter((x) => x.seq >= floor && !applied.includes(x.seq)).flatMap((x) => x.ranges);
          const grant = this.grants.get(name);
          if (grant && grant.seq > r.borrowSeq) back.push(...grant.ranges);
          inTransit += size(back);
          spent += r.spent;
          for (const x of [...r.share, ...back]) everywhere.push([x, name]);
          const held = size(r.share) + size(back);
          if (this.copies.has(name) || held > 0) shares[name] = held;
        });
        everywhere.sort((a, b) => a[0][0] - b[0][0]);
        everywhere.forEach(([[lo, hi], where], i) => {
          const next = everywhere[i + 1];
          if (next && next[0][0] < hi) problems.push(`token ${next[0][0]} is in ${where} and in ${next[1]}`);
          if (lo < 0 || hi > this.minted) problems.push(`${where} holds tokens ${lo} to ${hi - 1}, but only ${this.minted} were minted`);
        });
        const sum = everywhere.reduce((n, [r]) => n + size([r]), 0) + spent;
        if (!missing.length && sum !== this.minted) problems.push(`${this.minted} tokens were minted and ${sum} are accounted for`);
        return { state, pool: this.pool.count, shares, minted: this.minted, inTransit, spent, consistent: !missing.length && !problems.length, missing, problems };
      } finally {
        open();
      }
    });
  }
}
