/**
 * The leader: the one node that orders exclusive ops.
 *
 * It also
 *  - holds the authoritative state and a log of recent deltas, so it can
 *    answer each copy's gossip with just what that copy has not seen;
 *  - is the escrow bank: for each quantity it issues the serials and owns the
 *    unallocated tokens, grants shares to copies and reclaims them when it
 *    runs dry;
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
import { UNITS } from "./define.js";
import { ElasticError, failure, failureOf } from "./errors.js";
import { type Amounts, type Bundle, type Purse, type Range, type Till, Tokens, bundleSize, quantity, size } from "./escrow.js";
import { EventLog, RateMeter, type ElasticEvent, type EventKind } from "./events.js";
import type { CopyReport, GossipReply } from "./copy.js";
import type { Meta } from "./envelope.js";
import { firstState } from "./create.js";
import type { KeyEntry } from "./keys.js";
import { type Deps, type OpRequest, type Outcome, type Reply, type Topology, clone, names } from "./node.js";
import { decide } from "./policy.js";
import { Replica, isShort } from "./replica.js";
import type { Sig } from "./schema.js";

interface CopyRecord {
  region: string;
  /** Smoothed utilization of the copy's virtual CPU. */
  util: number;
}

/** The leader's account of one copy, by pool. It outlives the copy's place in the topology. */
interface Book {
  /** Upper bound on the tokens it holds: granted, not returned, not reported spent. */
  held: Amounts;
  /** Tokens it has reported spent, ever. */
  spent: Amounts;
  /** Units its methods have put, ever. The leader has minted a token for each. */
  put: Amounts;
}

/** What the leader itself has of one quantity. */
interface Pool {
  /** The unallocated tokens. */
  readonly tokens: Tokens;
  /** Serials 0 to `minted - 1` have been issued. */
  minted: number;
  /** Tokens spent by the leader itself, and by copies that are finished. */
  spent: number;
}

/** When a copy was last heard. Both times are on this leader's clock. */
interface Contact {
  /** For the failure detector: also set when we start to listen. */
  seen: number;
  /** All its writes acknowledged before this moment are in our state. */
  through: number;
  /** It has told this leader every key it ran, and runs the same version of the code. So it runs no op that is exclusive here. */
  aligned?: boolean;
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
  pools: [string, { ranges: Range[]; minted: number; spent: number }][];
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
  keys?: KeyEntry[];
  /** The clock that dated the keys, here and in the tail. */
  now: number;
}

/** The latest grant made to a copy. A copy has at most one borrow outstanding. */
interface Grant {
  seq: number;
  ranges: Bundle;
}

/** Where the units of one quantity are. */
export interface PoolAudit {
  /** Units in the leader's pool. */
  pool: number;
  /** Units held by each copy, counting those in flight between it and the leader. */
  shares: Record<string, number>;
  /** Units ever issued. */
  minted: number;
  /** The part of `shares` that was in flight. */
  inTransit: number;
  /** Units taken, counted by the runtime, not read from the state. */
  spent: number;
  /** Units put on a copy that the leader has not heard of yet, so not issued. */
  unissued: number;
}

/** What `audit()` reports. The totals are over all quantities. */
export interface Audit extends PoolAudit {
  state: any;
  /** The same for each quantity. */
  pools: Record<string, PoolAudit>;
  /**
   * True: one consistent snapshot with nothing wrong in it. The runtime has
   * checked for each quantity that `pool + Σ shares + spent == minted`, that no
   * token is in two places, and that the state shows as many units left as
   * the books. False: see `missing` and `problems`.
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
  ranges: Bundle;
}

/** Runs of one method before the leader gives up on it: a method that asks for ever more units. */
const MAX_RUNS = 50;
/** Sizes that change when something happens, never what happens. The stress harness makes them small, so that it happens often. */
export const limits = {
  /** Entries in the log for copies that are behind. */
  log: 4000,
  /** Look for something to compact after this many changes, and do it if at least so many entries go, and one in `compactShare`. */
  compactEvery: 2000,
  compactMin: 64,
  compactShare: 10,
};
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
  /** Retired: copies that have not confirmed that they stopped serving. */
  private stopping = new Set<string>();
  /** Set when sealed by a handoff: every message is forwarded here. */
  private movedTo: string | null = null;
  /** A later successor than `movedTo`, learned from an answer. Only a short cut: after a restart it is learned again. */
  private newest: string | null = null;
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
  /** Version at the last look for entries to compact. */
  private compactedAt = 0;

  /** By quantity. One that this node's code does not know (a copy may be newer) is kept like any other. */
  private pools = new Map<string, Pool>();
  private books = new Map<string, Book>();
  private contacts = new Map<string, Contact>();
  /** Copies being asked for tokens right now, by copy and pool. */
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
  /** Tokens wanted, by region and pool: a new copy starts with a share to match. */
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
      role: () => ({ active: this.active, retired: this.retired, stopping: [...this.stopping], movedTo: this.movedTo, handoffTo: this.handoffTo }),
      bank: live(() => ({ pools: this.poolImage(), seq: this.seq, books: [...this.books] })),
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
    this.stopping = new Set(role.stopping ?? []);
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
    this.loadPools(bank.pools);
    this.seq = bank.seq;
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

  /**
   * Sealed: the successor answers. Its reply names it, and routers learn the rest from it.
   * We learn from it too. Otherwise a copy that slept through many moves would go through
   * every leader there ever was, which can take longer than its deadline, each time.
   */
  private async passOn(method: string, args: unknown, meta: Meta): Promise<unknown> {
    const { config } = this.deps;
    const slow = method === "op" || method === "sequence" || method === "audit" || method === "moveTo";
    try {
      const r = await this.send(this.newest ?? this.movedTo!, method, args, { ms: slow ? config.opTimeoutMs : config.rpcTimeoutMs, sig: meta.s });
      const named = r?.leader ?? r?.topo?.leader?.name;
      if (typeof named === "string" && names.parse(named).gen > names.parse(this.newest ?? this.movedTo!).gen) this.newest = named;
      return r;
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
    if (this.active || this.retired || this.preparedVer >= 0) return { ok: true }; // idempotent: never mint twice
    const { delta, puts } = firstState(this.schema, m.params);
    this.params = m.params;
    if (delta !== undefined) this.applyDelta(delta, this.name);
    for (const [pool, n] of puts) this.mint(pool, n);
    this.active = true;
    this.topoAcked = 0;
    this.journal.checkpoint();
    this.lastControl = this.lastTickAt = this.lastMoveAt = clock.now();
    this.event("reset", this.region, `epoch ${this.epoch}`);
    this.stayUp();
    await this.publishTopology();
    return { ok: true };
  }

  /**
   * This epoch is over (`destroy`, or a reset). In this order: stop serving,
   * stop every copy, and only then say so. Once the answer is out no call can
   * be acknowledged any more, except by the nodes in `silent`: they did not
   * confirm, and learn it from the answer to their next gossip at the latest.
   */
  private async retire(): Promise<{ ok: true; silent: string[] }> {
    if (!this.retired) {
      this.retired = true;
      this.stopping = new Set([...this.copies.keys(), ...this.unlisted]);
      this.copies.clear();
      this.journal.tombstone(); // outlives everything the epoch wrote
      if (!this.handoffTo) this.deps.setTick(null);
    }
    await Promise.all(
      [...this.stopping].map(async (name) => {
        if (!(await this.ask(name, "stop"))) return;
        this.stopping.delete(name);
        this.journal.markSoft("role"); // lost: it is asked once more, or never
      }),
    );
    return { ok: true, silent: [...this.stopping, ...(this.handoffTo ? [this.handoffTo] : [])] };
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
      return this.hint(await this.guarded<Reply>("op", req, meta, async () => {
        const out = await this.keyed(req);
        return out.ok || req.key === undefined ? out : { ...out, sure: true };
      }), req);
    } catch (e) {
      return failureOf(e);
    }
  }

  /**
   * A call with an idempotency key runs at most once. The leader knows every
   * key it ran and every key gossip brought. If the key may have been sent
   * before (`first` is not set), a copy may also have run it and not said so
   * yet: ask them all, and have them promise not to run it later. Exclusive
   * ops run nowhere else, so nobody needs to be asked, except copies on older
   * code, where the op may have been a merge.
   */
  private keyed(req: OpRequest): Promise<Outcome> | Outcome {
    if (req.key === undefined || this.deps.def.classOf(req.op) === "read") return this.run(req);
    const rec = this.answered(req);
    if (rec) return this.replay(rec, req);
    const key = req.key;
    const under = this.answering.get(key);
    if (under) return under.then((out) => this.answered(req) ? this.replay(this.answered(req)!, req) : out);
    // Unless the caller says that this is the first attempt, a copy may have run it and not said so yet.
    const suspects = req.first ? [] : this.deps.def.classOf(req.op) === "exclusive" ? this.unaligned() : this.everyCopy();
    if (this.keys.full(this.deps.clock.now())) return this.noRoom(suspects.length ? "unknown" : "no");
    const p = (async () => {
      const missing = await this.seekKey(key, req.op, suspects);
      const found = this.answered(req);
      if (found) return this.replay(found, req);
      if (missing.length) return failure("unreachable", "unknown", `cannot tell whether this key already ran: no answer from ${missing.join(", ")}`, true);
      return this.run(req);
    })().finally(() => this.answering.delete(key));
    this.answering.set(key, p);
    return p;
  }

  /** Collect the answer for `key` from the copies, if one has it. Returns the copies that did not reply. */
  private async seekKey(key: string, op: string, copies: string[]): Promise<string[]> {
    const missing: string[] = [];
    await Promise.all(
      copies.map(async (name) => {
        const r = await this.ask<{ out: Outcome | null; op: string; a?: string }>(name, "seek", { key, op });
        if (!r) missing.push(name);
        else if (r.out) this.addKeys([[key, { op: r.op, at: 0, out: r.out, a: r.a }]], name);
      }),
    );
    return missing;
  }

  /** Copies that may have run, as a merge, an op that is exclusive here. A method changes its class only with a new version. */
  private unaligned(): string[] {
    return this.schema.sig.v > 1 ? this.everyCopy().filter((n) => !this.contacts.get(n)?.aligned) : [];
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
    if (req.read && cls !== "read") return this.notARead(req);
    if (!(await this.cpu.run(config.cpuMs[cls], () => true))) return failure("overloaded", "no");
    if (this.retired) return failure("retired", "no");
    this.stayUp();
    this.load.add(req.origin);
    if (cls === "read") return this.serveRead(req);
    if (cls === "exclusive") {
      if (def.fresh.has(req.op)) {
        const missing = await this.pull();
        if (missing.length > 0) return failure("unreachable", "no", `${req.op} did not run: no fresh state from ${missing.join(", ")}`);
      }
      this.exDemand.add(req.origin);
    }
    const none = new Map<string, number>();
    for (let i = 0; i < MAX_RUNS; i++) {
      if (this.retired) return failure("retired", "no"); // destroyed while this op waited: nobody would keep the write
      // Each run is synchronous, so an exclusive op sees exactly the ops ordered before it.
      const out = this.transact(req, none, cls === "exclusive" ? this.seq + 1 : undefined);
      if (!isShort(out)) return out;
      const { pool, need } = out;
      const silent = await this.gather(pool, need, null);
      const rec = this.answered(req); // gossip may have brought it meanwhile
      if (rec) return this.replay(rec, req);
      if (this.pool(pool).count >= need) continue;
      // "Sold out" is an answer about the whole object: give it only if everybody was asked.
      if (silent.length) return failure("unreachable", "no", `${silent.join(", ")} may hold tokens and did not answer`);
      none.set(pool, need);
    }
    return failure("overloaded", "no", `${req.op} still needed more units after ${MAX_RUNS} runs`);
  }

  protected purse(): Purse {
    return {
      count: (pool) => this.pool(pool).count,
      peek: (pool, n, skip) => this.pool(pool).peek(n, skip),
      room: (pool) => Number.MAX_SAFE_INTEGER - this.poolOf(pool).minted,
      leased: () => true,
    };
  }

  protected settle(till: Till, req: OpRequest): void {
    if (this.deps.def.classOf(req.op) === "exclusive") {
      this.seq++;
      this.journal.mark("bank");
    }
    for (const [pool, n] of till.taken) {
      const p = this.poolOf(pool);
      p.tokens.take(n);
      p.spent += n;
      this.tokenDemand.add(wants(req.origin, pool), n);
      this.journal.mark("bank");
    }
    for (const [pool, n] of till.puts) if (n) this.mint(pool, n);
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

  /** Issue `n` new serials. Only the leader does this, so no two units ever share one. */
  private mint(pool: string, n: number) {
    const p = this.poolOf(pool);
    const lo = p.minted;
    p.minted += n;
    this.pooled(pool, [[lo, lo + n]]);
    this.journal.mark("bank");
  }

  /** Put units into the pool. Those of a removed quantity (an old copy may still have some) are written off instead, as in `loadPools`. */
  private pooled(pool: string, ranges: Range[]) {
    const p = this.poolOf(pool);
    if (this.deps.def.removed?.includes(pool)) p.spent += size(ranges);
    else p.tokens.addAll(ranges);
  }

  private poolOf(name: string): Pool {
    let p = this.pools.get(name);
    if (!p) this.pools.set(name, (p = { tokens: new Tokens(), minted: 0, spent: 0 }));
    return p;
  }

  /** The unallocated tokens of one quantity; without a name, of the object's first. */
  pool(name = Object.keys(this.deps.def.pools)[0]!): Tokens {
    return this.poolOf(name).tokens;
  }

  private poolImage() {
    return [...this.pools].map(([name, p]): [string, { ranges: Range[]; minted: number; spent: number }] => [name, { ranges: p.tokens.ranges, minted: p.minted, spent: p.spent }]);
  }

  private loadPools(image: LeaderImage["pools"]) {
    this.pools = new Map(image.map(([name, p]) => [name, { tokens: new Tokens(p.ranges), minted: p.minted, spent: p.spent }]));
    // The units of a removed quantity are written off with its state: a later field of that name must not find them.
    for (const name of this.deps.def.removed ?? []) {
      const p = this.pools.get(name);
      if (!p?.tokens.count) continue;
      p.spent += p.tokens.count;
      (p as { tokens: Tokens }).tokens = new Tokens();
      this.journal.mark("bank");
    }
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

  /** False: this copy is finished. Nothing that still arrives from it may change anything. */
  private knows(copy: string): boolean {
    return this.copies.has(copy) || this.unlisted.has(copy);
  }

  protected applyDelta(delta: unknown, from: string, keys?: KeyEntry[]): void {
    if (delta !== undefined) this.joinState(delta);
    const entry: LogEntry = { ver: ++this.ver, from, delta, ...(keys?.length && { k: keys }) };
    this.log.push(entry);
    this.journal.log(entry);
    if (this.log.length > limits.log) {
      this.log.splice(0, this.log.length - limits.log / 2);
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
      const { held } = this.book(from);
      for (const [pool, ranges] of Object.entries(r.ranges)) {
        this.pooled(pool, ranges);
        held[pool] = (held[pool] ?? 0) - size(ranges);
      }
      n += bundleSize(r.ranges);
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

  private book(name: string): Book {
    let b = this.books.get(name);
    if (!b) this.books.set(name, (b = { held: {}, spent: {}, put: {} }));
    return b;
  }

  /** The totals are cumulative, so a late or repeated message changes nothing. */
  private noteSpent(from: string, spent: Amounts) {
    const b = this.book(from);
    for (const [pool, n] of Object.entries(spent)) {
      const had = b.spent[pool] ?? 0;
      if (!(n > had)) continue;
      b.held[pool] = (b.held[pool] ?? 0) - (n - had);
      b.spent[pool] = n;
      this.journal.markSoft("bank"); // lost: the copy says it again
    }
  }

  /** Units that methods on a copy have put, as totals too. They get their serials here. */
  private notePut(from: string, put: Amounts) {
    const b = this.book(from);
    for (const [pool, n] of Object.entries(put)) {
      const had = b.put[pool] ?? 0;
      if (!(n > had)) continue;
      const more = Math.min(n - had, Number.MAX_SAFE_INTEGER - this.poolOf(pool).minted);
      if (more < n - had) this.event("warn", names.regionOf(from), `${pool} is full: ${n - had - more} units were dropped`);
      b.put[pool] = n;
      this.mint(pool, more); // marks "bank", which holds the books as well
    }
  }

  /** The copy is retired and empty: take back a grant it never received, and forget it. */
  private forget(from: string, borrowSeq: number) {
    for (const [pool, n] of Object.entries(this.books.get(from)?.spent ?? {})) this.poolOf(pool).spent += n;
    this.books.delete(from);
    this.contacts.delete(from);
    const g = this.grants.get(from);
    if (g && g.seq > borrowSeq) for (const [pool, ranges] of Object.entries(g.ranges)) this.pooled(pool, ranges);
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
      /** The copy keeps back writes that this leader's code cannot store. */
      held?: boolean;
      keys?: KeyEntry[];
      returns?: TokenReturn[];
      returnFloor?: number;
      /** Units the copy has spent and put, ever. */
      spent?: Amounts;
      put?: Amounts;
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
      const rec = this.copies.get(m.from);
      // A copy that is finished has told us everything: this is a late or repeated
      // message, and its slots may have been compacted. Joining it would count them twice.
      const known = this.knows(m.from);
      // Acknowledging a delta we would garble loses writes a client was told are safe.
      const refused = known ? this.takeDelta(m.delta, m.keys ?? [], m.from, meta.s) : null;
      if (known) {
        const c = this.contacts.get(m.from) ?? { seen: 0, through: -Infinity, silentUntil: 0 };
        this.contacts.set(m.from, c);
        c.seen = this.deps.clock.now();
        c.silentUntil = 0;
        if (!refused) c.aligned = (meta.s?.v ?? 0) === this.schema.sig.v;
        if (!refused && !m.held && m.echo?.leader === this.name) c.through = Math.max(c.through, m.echo.at + m.echo.held);
        if (m.returns) this.applyReturns(m.from, m.returns, m.returnFloor);
        if (m.spent) this.noteSpent(m.from, m.spent);
        if (m.put) this.notePut(m.from, m.put);
        if (m.final && !rec && !refused) this.forget(m.from, m.borrowSeq ?? 0);
      }
      if (m.load) this.demand.addAll(m.load);
      if (rec && m.util !== undefined) rec.util = 0.7 * rec.util + 0.3 * m.util;

      const reply: GossipReply = { ver: this.ver, at: this.deps.clock.now(), leader: this.name, sig: this.schema.sig, age: this.behind(m.from) };
      if (refused) reply.refused = refused;
      if (this.keys.full(this.deps.clock.now())) reply.keysFull = true;
      if (!rec && !this.starting.has(m.from)) reply.retire = true;
      if (m.topoVer !== undefined && m.topoVer < this.topoVersion) reply.topo = this.topology();
      if (m.sinceVer >= this.logFloor) {
        // Delta-state reply: join every entry this copy has not seen (skip its own).
        let acc: unknown = null;
        let i = this.log.length;
        while (i > 0 && this.log[i - 1]!.ver > m.sinceVer) i--;
        for (; i < this.log.length; i++) {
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

  /** `want` lists what a copy would like of each pool, `need` what an op there is waiting for. */
  private borrow(m: { seq: number; from: string; region: string; want: Amounts; need?: Amounts }, meta: Meta) {
    return this.guarded("borrow", m, meta, async (): Promise<Loan> => {
      const again = () => this.repeatedBorrow(m.from, m.seq);
      const seen = again();
      if (seen) return seen;
      const asked = Object.entries(m.want).map(([pool, want]) => ({ pool, want: quantity(want, "borrow"), need: quantity(m.need?.[pool] ?? 0, "borrow: need", 0) }));
      await this.cpu.run(this.deps.config.cpuMs.exclusive, () => true);
      const silent = await Promise.all(asked.map((a) => this.gather(a.pool, Math.max(1, a.need), m.from)));
      const raced = again(); // a retry of the same request may have overtaken this one
      if (raced) return raced;
      const out: Loan = { ranges: {}, exhausted: [], short: [], missing: {}, leader: this.name };
      asked.forEach(({ pool, want, need }, i) => {
        // An order that is waiting is served whole or not at all: a partial grant
        // would only strand units there. Beyond that, never hand out more than
        // half of what is left, so the tail is shared.
        const tokens = this.pool(pool);
        const left = tokens.count;
        const give = left < need ? 0 : Math.max(need, Math.min(want, Math.ceil(left / 2)));
        if (give > 0) {
          out.ranges[pool] = tokens.split(give);
          const { held } = this.book(m.from);
          held[pool] = (held[pool] ?? 0) + give;
          this.event("borrow", m.region, `${give} ${label(pool)} to ${m.from.split("/").slice(-2).join("/")}`);
        }
        // A borrow is the ordered part of a take: weight it by the tokens it
        // carries (≈ that region's buys), not by how often a small region asks.
        this.exDemand.add(m.region, give);
        this.tokenDemand.add(wants(m.region, pool), give);
        if (give === 0 && silent[i]!.length) out.missing[pool] = `${silent[i]!.join(", ")} may hold some and did not answer`;
        else if (left === 0) out.exhausted.push(pool);
        if (left < need) out.short.push(pool);
      });
      if (Object.keys(out.ranges).length) {
        this.grants.set(m.from, { seq: m.seq, ranges: out.ranges });
        this.journal.mark("grants");
        this.journal.mark("bank");
      }
      return out;
    });
  }

  /** The answer to a borrow that must not be granted (again), or null. */
  private repeatedBorrow(from: string, seq: number): Loan | null {
    const answer = (ranges: Bundle): Loan => ({ ranges, exhausted: [], short: [], missing: {}, leader: this.name });
    if (!this.knows(from)) return answer({}); // finished: a late message
    const last = this.grants.get(from);
    if (!last || seq > last.seq) return null;
    return answer(seq === last.seq ? last.ranges : {});
  }

  /**
   * Get `need` tokens into the pool: first ask copies for half of what they
   * hold, then for everything. Goes on as soon as enough has arrived, and
   * never waits longer than `releaseTimeoutMs` for a copy that is cut off.
   * Returns the copies that may still sell tokens and did not answer.
   */
  private async gather(pool: string, need: number, except: string | null): Promise<string[]> {
    const { clock } = this.deps;
    const tokens = this.pool(pool);
    let silent: string[] = [];
    for (let round = 0; round < 3 && tokens.count < need; round++) {
      const holders = [...this.books].filter(([n, b]) => n !== except && (b.held[pool] ?? 0) > 0 && !this.lapsed(n)).map(([n]) => n);
      silent = holders.filter((n) => (this.contacts.get(n)?.silentUntil ?? 0) > clock.now());
      const asked = holders.filter((n) => !silent.includes(n));
      if (asked.length === 0) break;
      await new Promise<void>((enough) => {
        let waiting = asked.length;
        for (const n of asked) {
          void this.askForTokens(n, pool, round === 0 ? 0.5 : 1).then((ok) => {
            if (!ok) silent.push(n);
            if (--waiting === 0 || tokens.count >= need) enough();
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
  private askForTokens(name: string, pool: string, fraction: number): Promise<boolean> {
    const id = `${name} ${pool}`;
    let p = this.asking.get(id);
    if (!p) {
      const reply = this.send<{ back: TokenReturn | null; earlier?: TokenReturn[]; spent: Amounts }>(name, "release", { pool, fraction }, { ms: this.deps.config.releaseTimeoutMs });
      p = reply
        .then(
          (r) => {
            // Skip it if the copy has drained since: its last gossip carried this return too.
            if (!this.books.has(name) || !this.active) return true;
            const got = this.applyReturns(name, [...(r.earlier ?? []), ...(r.back ? [r.back] : [])]);
            this.noteSpent(name, r.spent);
            if (got > 0) this.event("reclaim", this.region, `${got} ${label(pool)} from ${name.split("/").slice(-2).join("/")}`);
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
        .finally(() => this.asking.delete(id));
      this.asking.set(id, p);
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
    if (this.ver - this.compactedAt >= limits.compactEvery) this.compact();
    if (d.moveLeaderTo && !starting) await this.handoff(d.moveLeaderTo);
  }

  /**
   * Drop what the state no longer needs: slots of copies and leaders that are
   * finished, and markers of deleted rows. A compacted state must never meet
   * the old one in a `join`, or finished writers count twice. It cannot:
   *  - copies only ever hear from the leader, and because the log starts anew
   *    each of them gets the whole state next, which replaces its own;
   *  - a copy's own writes are in its own slots, and it is not finished until
   *    we have forgotten it. It runs nothing after its final message, and
   *    `gossip` ignores what comes from it later;
   *  - a handoff runs under the same lock, so it sees one form or the other;
   *  - the journal starts again with a checkpoint.
   */
  compact(min = limits.compactMin): number {
    this.compactedAt = this.ver;
    const live = new Set([this.name, ...this.copies.keys(), ...this.unlisted]);
    const c = this.deps.def.compact?.(this.state, (w) => !live.has(w));
    if (!c || c.removed < min || c.removed * limits.compactShare < c.entries) return 0;
    this.state = this.schema.fill(c.state);
    this.log = [];
    this.logFloor = this.compactedAt = ++this.ver;
    this.journal.checkpoint();
    return c.removed;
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
    const copiesThere = 1 + [...this.copies.values()].filter((c) => c.region === region).length;
    const share = Object.fromEntries(Object.keys(this.deps.def.pools).map((p) => [p, (this.tokenDemand.rates[wants(region, p)] ?? 0) / copiesThere]));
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
      now,
      state: this.schema.sparse(this.state),
      ver: this.ver,
      seq: this.seq,
      params: this.params,
      pools: this.poolImage(),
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
    // Without the time the message travelled, so keys look a little younger than they are.
    this.keys.load(img.keys ?? [], this.deps.clock.now() - img.now);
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
    if (img.keys) this.keys.load(img.keys, now - img.now);
    for (const e of m.tail) {
      if (e.delta !== undefined) this.state = this.schema.join(this.state, (e.delta = this.schema.adopt(e.delta, meta.s)));
      if (e.k) this.keys.load((e.k = e.k.map(([k, r]) => [k, { ...r, at: r.at + now - img.now }])));
    }
    this.log = m.tail;
    // Copies that synced before `base` must get a snapshot: this log starts there.
    this.logFloor = m.base;
    this.ver = img.ver;
    this.seq = img.seq;
    this.params = img.params;
    this.loadPools(img.pools);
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
    for (const r of this.deps.latency.regions) copies[r] = 0;
    for (const c of this.copies.values()) {
      copies[c.region] = (copies[c.region] ?? 0) + 1;
    }
    const inBooks = (f: (b: Book) => number, of = (_name: string) => true) => [...this.books].reduce((n, [name, b]) => n + (of(name) ? Math.max(0, f(b)) : 0), 0);
    const pools: Record<string, PoolStats> = {};
    for (const pool of new Set([...Object.keys(this.deps.def.pools), ...this.pools.keys()])) {
      const p = this.poolOf(pool);
      const shares: Record<string, number> = {};
      for (const [name, b] of this.books) shares[names.regionOf(name)] = (shares[names.regionOf(name)] ?? 0) + Math.max(0, b.held[pool] ?? 0);
      pools[pool] = {
        pool: p.tokens.count,
        shares,
        minted: p.minted,
        spent: p.spent + inBooks((b) => b.spent[pool] ?? 0),
        lapsed: inBooks((b) => b.held[pool] ?? 0, (name) => this.lapsed(name)),
      };
    }
    return {
      leader: this.name,
      leaderRegion: this.region,
      epoch: this.epoch,
      copies,
      ...sumPools(Object.values(pools), { pool: 0, shares: {}, minted: 0, spent: 0, lapsed: 0 }),
      pools,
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
   * includes every merge acknowledged before the call. Returns
   * the copies that could not be reached, or whose writes we cannot read.
   */
  private async pull(): Promise<string[]> {
    const missing: string[] = [];
    await Promise.all(
      this.everyCopy().map(async (name) => {
        const r = await this.ask<CopyReport>(name, "report");
        // Finished since we asked: its final message brought everything, and its slots may have
        // been compacted. Joining the report now would count them twice.
        if (!this.knows(name)) return;
        if (!r || this.takeDelta(r.delta, r.keys, name, r.sig)) return void missing.push(name);
        // What the state now shows as put must be there to take.
        this.noteSpent(name, r.spent);
        this.notePut(name, r.put);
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
        const missing: string[] = [];
        const problems: string[] = [];
        let unread = false;
        if (this.damage) problems.push(this.damage);
        // A copy that is being started serves nobody yet, but it may have borrowed.
        const holders = [...this.everyCopy(), ...[...this.starting].filter((n) => this.books.has(n))];
        const reports = await Promise.all(holders.map((name) => this.ask<CopyReport>(name, "report")));
        // Destroyed meanwhile: copies that have stopped report nothing, and it would look like a loss.
        if (this.retired) throw new ElasticError("retired", `${this.name} does not lead`);
        const answers: { name: string; r: CopyReport; flying: Bundle[] }[] = [];
        holders.forEach((name, i) => {
          const r = reports[i];
          if (!r) return void missing.push(name);
          if (r.damage) problems.push(`${name}: ${r.damage}`);
          if (r.delta !== undefined) {
            const refused = this.schema.refuses(r.delta, r.sig);
            if (refused) (unread = true), problems.push(`${name} holds writes that the leader cannot read: ${refused}`);
            else state = this.schema.join(state, this.schema.adopt(r.delta, r.sig));
          }
          const applied = this.returnsApplied.get(name) ?? [];
          const floor = this.returnFloor.get(name) ?? 0;
          const flying = r.returning.filter((x) => x.seq >= floor && !applied.includes(x.seq)).map((x) => x.ranges);
          const grant = this.grants.get(name);
          if (grant && grant.seq > r.borrowSeq) flying.push(grant.ranges);
          answers.push({ name, r, flying });
        });
        const pools: Record<string, PoolAudit> = {};
        const known = [Object.keys(this.deps.def.pools), [...this.pools.keys()], ...answers.flatMap(({ r }) => [Object.keys(r.share), Object.keys(r.put)])];
        for (const pool of new Set(known.flat())) pools[pool] = this.auditPool(pool, answers, missing.length === 0, problems);
        // The state counts what methods did, the books where units went. They move in one step, so they must agree.
        if (!missing.length && !unread) {
          // (Not each total by itself: units of a removed field of the same name are in the books as spent.)
          for (const [pool, { put, taken }] of Object.entries(this.deps.def.units?.(state) ?? {})) {
            const { minted, unissued, spent } = pools[pool]!;
            if (put - taken !== minted + unissued - spent) problems.push(`${label(pool)}: the state shows ${put - taken} units (${put} put, ${taken} taken), and the books ${minted + unissued - spent} (${minted + unissued} and ${spent})`);
          }
        }
        return {
          state,
          ...sumPools(Object.values(pools), { pool: 0, shares: {}, minted: 0, inTransit: 0, spent: 0, unissued: 0 }),
          pools,
          consistent: !missing.length && !problems.length,
          missing,
          problems,
        };
      } finally {
        open();
      }
    });
  }

  /** Place every token of one pool, and add to `problems` what does not fit. */
  private auditPool(pool: string, answers: { name: string; r: CopyReport; flying: Bundle[] }[], complete: boolean, problems: string[]): PoolAudit {
    const { tokens, minted, spent: own } = this.poolOf(pool);
    const at = label(pool);
    const out: PoolAudit = { pool: tokens.count, shares: {}, minted, inTransit: 0, spent: own, unissued: 0 };
    const everywhere: [Range, string][] = tokens.ranges.map((r) => [r, "the pool"]);
    for (const { name, r, flying } of answers) {
      const back = flying.flatMap((b) => b[pool] ?? []);
      const share = r.share[pool] ?? [];
      out.inTransit += size(back);
      out.spent += r.spent[pool] ?? 0;
      out.unissued += Math.max(0, (r.put[pool] ?? 0) - (this.books.get(name)?.put[pool] ?? 0));
      for (const x of [...share, ...back]) everywhere.push([x, name]);
      const held = size(share) + size(back);
      if (this.copies.has(name) || held > 0) out.shares[name] = held;
    }
    everywhere.sort((a, b) => a[0][0] - b[0][0]);
    everywhere.forEach(([[lo, hi], where], i) => {
      const next = everywhere[i + 1];
      if (next && next[0][0] < hi) problems.push(`${at}: token ${next[0][0]} is in ${where} and in ${next[1]}`);
      if (lo < 0 || hi > minted) problems.push(`${at}: ${where} holds tokens ${lo} to ${hi - 1}, but only ${minted} were minted`);
    });
    const sum = everywhere.reduce((n, [r]) => n + size([r]), 0) + out.spent;
    if (complete && sum !== minted) problems.push(`${at}: ${minted} tokens were minted and ${sum} are accounted for`);
    return out;
  }
}

/** Key of a region's demand for one quantity. */
const wants = (region: string, pool: string) => `${region} ${pool}`;
/** How events and problems name the units of a pool. */
const label = (pool: string) => (pool === UNITS ? "tokens" : pool);

/** The answer to a `borrow`. `exhausted`: nobody else has any. `short`: the waiting order cannot be covered. `missing`: why that is not certain. */
export interface Loan {
  ranges: Bundle;
  exhausted: string[];
  short: string[];
  missing: Record<string, string>;
  leader: string;
}

export interface PoolStats {
  pool: number;
  /** By region. At most: what a copy has sold since its last gossip still counts. */
  shares: Record<string, number>;
  minted: number;
  spent: number;
  /** Units (at most) of copies whose `escrow.leaseMs` has run out. */
  lapsed: number;
}

/** Add up the numbers of all quantities. */
function sumPools<T extends { shares: Record<string, number> }>(xs: T[], zero: T): T {
  const out: any = zero;
  for (const x of xs) {
    for (const [k, v] of Object.entries(x)) {
      if (k !== "shares") out[k] += v;
      else for (const [who, n] of Object.entries(x.shares)) out.shares[who] = (out.shares[who] ?? 0) + n;
    }
  }
  return out;
}
