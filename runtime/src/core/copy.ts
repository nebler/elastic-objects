/**
 * A copy: one regional replica of the object.
 *
 *  - Reads are served from local state (leader snapshot + own deltas). A copy
 *    that has not heard from the leader for `maxStalenessMs` syncs first.
 *  - Merges are joined locally and buffered; every `gossipMs` the buffer is
 *    sent to the leader, which answers with everyone else's deltas.
 *  - Escrow ops spend the copy's own share of tokens. When the share runs low
 *    the copy borrows more from the leader, ahead of time if it can.
 *  - Exclusive ops are forwarded to the leader (routers normally send them
 *    there directly), and so are calls with an idempotency key that may have
 *    been sent before.
 *
 * Durability: a copy persists only what nobody else has, i.e. its own deltas
 * and keys until the leader has acknowledged them, its token share, and the
 * tokens it is handing back. The rest of its state belongs to the leader.
 * After a restart it therefore syncs with the leader before it serves anything.
 */
import { within } from "./clock.js";
import type { Meta } from "./envelope.js";
import { failure, failureOf } from "./errors.js";
import { Tokens, size, type Range } from "./escrow.js";
import type { KeyEntry } from "./keys.js";
import type { TokenReturn } from "./leader.js";
import { RateMeter } from "./events.js";
import { type Deps, type OpRequest, type Outcome, type Reply, type Topology, clone } from "./node.js";
import { Replica } from "./replica.js";
import type { Sig } from "./schema.js";

export interface GossipReply {
  ver: number;
  /** The leader's clock. Only the leader itself compares it with anything. */
  at: number;
  leader: string;
  /** Schema of the leader. */
  sig: Sig;
  /** Every copy's writes up to this many ms before the reply are in it. */
  age: number;
  /** The leader could not take our delta and keys: keep them. Says why. */
  refused?: string;
  delta?: unknown;
  snapshot?: unknown;
  topo?: Topology;
  /** The leader no longer lists this copy: stop. */
  retire?: boolean;
}

/** What the leader learns from a `report`: enough to place every token and see every sale. */
export interface CopyReport {
  sig: Sig;
  /** Own deltas the leader may not have yet. */
  delta: unknown;
  keys: KeyEntry[];
  share: Range[];
  /** Tokens spent here, ever. */
  spent: number;
  returning: TokenReturn[];
  /** Last grant added to the share; a later one is still on its way. */
  borrowSeq: number;
  damage: string | null;
}

export class Copy extends Replica {
  leader = "";
  private ready = false;
  private retired = false;
  /** Retired, and the leader has acknowledged every delta and token. */
  private drained = false;
  private draining: Promise<void> | null = null;
  /** Restarted: leader state (and our own acknowledged deltas) must be fetched before serving. */
  private needSync = false;
  private sinceVer = 0;
  /** Our clock when we sent the last gossip that was answered: never the leader's clock. */
  private syncedAt = 0;
  /** How far the leader itself was behind the other copies then. */
  private leaderAge = 0;
  /** The leader's clock in its last reply, and ours when we got it: lets it date our next message. */
  private heard: { leader: string; at: number; got: number } | null = null;
  private topo: Topology | null = null;
  /** The leader's schema, as far as we know. */
  private leaderSig: Sig | undefined;
  private pending: unknown = null;
  private pendingCount = 0;
  private pendingKeys: KeyEntry[] = [];
  /** The delta and keys of the gossip round in flight (null if none, or if it failed). */
  private sending: unknown = null;
  private sendingKeys: KeyEntry[] = [];
  /**
   * Own writes that the leader's older code cannot store. They are durable
   * here, and offered again with every heartbeat until the leader is upgraded.
   */
  private held: unknown = null;
  /** The held writes in the gossip round in flight: still only here until it is answered. */
  private offering: unknown = null;
  /** Own deltas are numbered; those up to `acked` are at the leader or in `held`. */
  private logged = 0;
  private acked = 0;
  private gossiping: Promise<void> | null = null;

  readonly share = new Tokens();
  private spent = 0;
  private borrowing: Promise<void> | null = null;
  private exhaustedUntil = 0;
  /** The last borrow got no answer, or the leader could not reach everyone who holds tokens. */
  private incomplete = "";
  /** The leader could not cover the largest waiting order; it may once it has our share too. */
  private short = false;
  /** Units wanted by each op that is waiting for a borrow. */
  private waiting: number[] = [];
  private escrowRate = new RateMeter();
  private lastTick = 0;
  private servedSinceGossip = 0;
  /**
   * Grants applied so far. A borrow asks for grant `borrowSeq + 1`, and the
   * leader answers a repeated request with the same grant. So a grant lost
   * with a reply or in a crash is simply fetched again.
   */
  private borrowSeq = 0;
  /**
   * Tokens handed back but not yet acknowledged by a gossip reply. They are
   * resent every round until acknowledged; the leader applies each seq once.
   * They are in neither the share nor the pool meanwhile, so a lost reply
   * can delay them but never put them in two places.
   */
  private returning: TokenReturn[] = [];
  private returnSeq = 0;

  constructor(name: string, deps: Deps) {
    super(name, deps);
  }

  // ---- durability ----------------------------------------------------------

  protected sections() {
    return {
      life: () => ({ leader: this.leader, ready: this.ready, retired: this.retired, drained: this.drained }),
      purse: () => ({ share: this.share.ranges, borrowSeq: this.borrowSeq, spent: this.spent }),
      returns: () => ({ returning: this.returning, returnSeq: this.returnSeq }),
      // One section, so that `acked` never covers a held delta that is not on disk.
      acked: () => ({ n: this.acked, held: this.joinAll([this.held, this.offering]) }),
    };
  }

  /** Own deltas and keys not yet acknowledged, and the number of the last delta. */
  protected base() {
    if (this.drained) return null;
    return { pending: this.unacked(), count: this.pendingCount, logged: this.logged, keys: this.keys.entries(), unsent: this.unsentKeys().map(([k]) => k) };
  }

  private unsentKeys(): KeyEntry[] {
    return [...this.sendingKeys, ...this.pendingKeys];
  }

  private joinAll(ds: unknown[]): unknown {
    let acc: unknown = null;
    for (const d of ds) if (d) acc = this.schema.join(acc ?? this.deps.def.state(), d);
    return acc;
  }

  private unacked(): unknown {
    return this.joinAll([this.held, this.sending, this.pending]);
  }

  protected async recover() {
    const rec = await this.journal.load();
    if (!rec) return;
    const { life, purse, returns, acked } = rec.sections;
    ({ leader: this.leader, ready: this.ready, retired: this.retired, drained: this.drained } = life);
    if (!this.ready || this.drained) return;
    const { config, clock, setTick } = this.deps;
    const entries = rec.entries as { n: number; d: unknown; k?: KeyEntry[] }[];
    this.schema.mustRead([acked.held, rec.base.pending, ...entries.map((e) => e.d)], rec.sig);
    this.share.ranges = purse.share;
    this.borrowSeq = purse.borrowSeq;
    this.spent = purse.spent;
    this.returning = returns.returning;
    this.returnSeq = returns.returnSeq;
    this.acked = acked.n;
    this.held = null;
    this.keys.load(rec.base.keys);
    const unsent = new Set<string>(rec.base.unsent);
    this.pendingKeys = (rec.base.keys as KeyEntry[]).filter(([k]) => unsent.has(k));
    // Replaying an acknowledged delta is harmless, so a checkpoint base is
    // always joined, and entries only if they are not known to be delivered.
    const mine = (d: unknown) => (d ? this.schema.adopt(d, rec.sig) : null);
    this.pending = this.joinAll([mine(rec.base.pending), mine(acked.held)]);
    this.pendingCount = rec.base.count;
    this.logged = rec.base.logged;
    for (const e of entries) {
      this.logged = e.n;
      if (e.k) this.keys.load(e.k);
      if (e.n <= acked.n) continue;
      if (e.k) this.pendingKeys.push(...e.k.filter(([, r]) => r.out)); // fences are ours alone
      if (e.d === undefined) continue;
      this.pending = this.joinAll([this.pending, mine(e.d)]);
      this.pendingCount++;
    }
    if (this.pending) this.state = this.schema.join(this.state, clone(this.pending));
    this.needSync = true;
    this.sinceVer = -1; // ask for a full snapshot
    this.syncedAt = -Infinity;
    this.lastTick = clock.now();
    setTick(this.retired ? config.idleGossipMs : config.gossipMs);
  }

  // ---- messages ------------------------------------------------------------

  protected async dispatch(method: string, args: any, meta: Meta): Promise<unknown> {
    switch (method) {
      case "init": return this.init(args, meta);
      case "op": return this.op(args);
      case "release": return this.release(args.fraction);
      case "flush": await this.gossip(); return { share: this.share.count };
      case "report": return this.report();
      case "seek": return this.seek(args);
      case "retire": return this.retire();
      default: throw new Error(`copy: unknown method ${method}`);
    }
  }

  /** Pre-copied snapshot from the leader. The copy is listed only after this returns. */
  private init(m: { leader: string; snapshot: unknown; ver: number; at: number; tokensPerSec?: number }, meta: Meta) {
    if (this.ready || this.retired) return { ok: true }; // a resent init must not undo anything
    this.leader = m.leader;
    this.leaderSig = meta.s;
    if (this.outdated()) this.needSync = true; // forward everything until this node is upgraded
    else this.state = this.schema.adopt(m.snapshot, meta.s);
    this.sinceVer = m.ver;
    this.heard = { leader: m.leader, at: m.at, got: this.deps.clock.now() };
    this.syncedAt = -Infinity; // the snapshot has travelled for an unknown time
    this.ready = true;
    this.journal.mark("life");
    this.lastTick = this.deps.clock.now();
    this.deps.setTick(this.deps.config.gossipMs);
    void this.gossip(); // answered by the time we are listed
    if (this.deps.def.escrow) {
      this.escrowRate.load({ x: m.tokensPerSec ?? 0 }); // what buyers here have been asking for
      void this.refill();
    }
    return { ok: true };
  }

  async op(req: OpRequest): Promise<Reply> {
    return this.hint(await this.opInner(req), req);
  }

  private async opInner(req: OpRequest): Promise<Outcome> {
    const { config } = this.deps;
    const cls = this.deps.def.classOf(req.op);
    if (!this.ready && !this.leader) return failure("retired", "no"); // never initialised: stale route
    if (!this.ready || this.retired || cls === "exclusive" || cls === undefined || this.outdated()) return this.forward(req);
    // Only the leader can find out whether somebody else ran this key already.
    if (req.key !== undefined && !req.first && cls !== "read" && !this.answered(req)?.out) return this.forward(req);
    if (this.needSync) {
      // Our own acknowledged deltas live at the leader. Serving without them
      // would reuse their counter slots, so sync first or let the leader serve.
      await this.syncBriefly();
      if (this.needSync || this.retired) return this.forward(req);
    }
    if (cls === "merge" && this.pendingCount >= config.maxPendingDeltas) return failure("overloaded", "no");

    if (!(await this.cpu.run(config.cpuMs[cls], () => true))) return failure("overloaded", "no");
    this.load.add(req.origin);
    this.servedSinceGossip++;

    if (cls === "read") {
      // Out of contact: sync first, but never hold a read longer than a quarter
      // of the bound; if the leader is slow the reply says how stale it is.
      if (this.age().sync > config.maxStalenessMs) await this.syncBriefly();
      return this.serveRead(req);
    }
    const done = this.instead(req);
    if (done) return done;
    if (cls === "merge") return this.serveMerge(req);
    return this.escrowOp(req);
  }

  private async syncBriefly(): Promise<void> {
    const { clock, config } = this.deps;
    await within(clock, config.maxStalenessMs / 4, this.gossip(), "sync").catch(() => {});
  }

  /**
   * Checked in the same step in which a write op would run: must it not run
   * here after all? Its key may have been answered, or fenced for the leader,
   * while the op waited.
   */
  private instead(req: OpRequest): Outcome | Promise<Outcome> | null {
    if (this.drained) return this.forward(req); // nobody would collect the delta
    const rec = this.answered(req);
    if (!rec) return null;
    return rec.out ? this.replay(rec, req) : this.forward(req);
  }

  private async escrowOp(req: OpRequest): Promise<Outcome> {
    const { clock, config } = this.deps;
    const n = this.tokensFor(req);
    if (typeof n !== "number") return n;
    this.escrowRate.add("x", n);
    const until = clock.now() + config.rpcTimeoutMs;
    for (let attempt = 0; this.share.count < n && attempt < 3; attempt++) {
      if (clock.now() < this.exhaustedUntil || clock.now() >= until) break;
      this.waiting.push(n);
      try {
        await within(clock, until - clock.now(), this.refill(), "borrow");
      } catch {
        this.incomplete = "the leader did not answer";
      } finally {
        this.waiting.splice(this.waiting.indexOf(n), 1);
      }
      if (this.retired) return this.forward(req);
      const done = this.instead(req);
      if (done) return done;
      if (this.incomplete || this.short) break;
    }
    if (!this.leased()) {
      await this.syncBriefly();
      if (this.retired) return this.forward(req);
      const done = this.instead(req);
      if (done) return done;
      if (!this.leased()) return failure("unreachable", "no", "this copy has been out of contact with the leader for too long to sell");
    }
    if (this.share.count < n) {
      // "Sold out" must be true of the whole object. If somebody who may hold
      // tokens did not answer, refuse instead.
      if (this.incomplete) return failure("unreachable", "no", `not enough tokens here, and ${this.incomplete}`);
      // The leader knows of no tokens but ours. Otherwise ask it to collect them.
      if (clock.now() < this.exhaustedUntil) return this.exhausted(req);
      return this.forward(req);
    }
    const out = this.spendEscrow(req, this.share, n, () => {
      this.spent += n;
      this.journal.mark("purse"); // the sale and the spent token share one commit
    });
    if (this.share.count < this.lowWater()) void this.refill();
    return out;
  }

  /** With `escrow.leaseMs`: the leader has not written our tokens off yet. Dated from when we sent, so it ends before the leader's own count does. */
  private leased(): boolean {
    const { leaseMs } = this.deps.config.escrow;
    return leaseMs === 0 || this.deps.clock.now() - this.syncedAt < leaseMs;
  }

  private async forward(req: OpRequest): Promise<Outcome> {
    try {
      return await this.send<Outcome>(this.leader, "op", req, { ms: this.deps.config.opTimeoutMs });
    } catch (e) {
      return failureOf(e);
    }
  }

  /** The leader runs a newer version: its state may mean something our `join` and methods do not know. */
  private outdated(): boolean {
    return (this.leaderSig?.v ?? 0) > this.schema.sig.v;
  }

  // ---- state and gossip ----------------------------------------------------

  protected topology() {
    return this.topo;
  }

  protected age() {
    const sync = Math.max(0, this.deps.clock.now() - this.syncedAt);
    return { sync, stale: sync + this.leaderAge };
  }

  protected applyDelta(delta: unknown, _from: string, keys?: KeyEntry[]): void {
    if (delta !== undefined) {
      this.joinState(delta);
      // In place: nothing else holds `pending`, and copying it for every op
      // would cost more the longer the leader is away.
      this.pending = this.schema.join(this.pending ?? this.deps.def.state(), delta);
      this.pendingCount++;
    }
    if (keys) this.pendingKeys.push(...keys);
    this.journal.log({ n: ++this.logged, d: delta, ...(keys && { k: keys }) });
  }

  /** One gossip round with the leader. Concurrent callers share the round. */
  gossip(): Promise<void> {
    this.gossiping ??= this.gossipOnce().then(
      () => {},
      () => {},
    ).finally(() => (this.gossiping = null));
    return this.gossiping;
  }

  private queueReturn(ranges: Range[]): TokenReturn | null {
    if (ranges.length === 0) return null;
    const r = { seq: ++this.returnSeq, ranges };
    this.returning.push(r);
    this.journal.mark("purse");
    this.journal.mark("returns");
    return r;
  }

  /** One round. Returns false if the leader could not be reached, or could not take our writes. */
  private async gossipOnce(returnAll = false): Promise<boolean> {
    const { clock } = this.deps;
    this.servedSinceGossip = 0;
    const count = this.pendingCount;
    const sentThrough = this.logged;
    // What the leader's code cannot store stays here. Held writes are tried
    // again whenever it may have been upgraded: `split` decides by its schema.
    const { now: delta, later } = this.schema.split(this.held ? this.unacked() : this.pending, this.leaderSig);
    this.offering = this.held;
    this.sending = delta;
    this.sendingKeys = this.pendingKeys;
    this.held = later;
    this.pending = null;
    this.pendingCount = 0;
    this.pendingKeys = [];
    this.queueReturn(returnAll ? this.share.split(this.share.count) : this.excessShare());
    const returns = this.returning.slice();
    const sentAt = clock.now();
    let reply: GossipReply | undefined;
    try {
      reply = await this.send<GossipReply>(this.leader, "gossip", {
        from: this.name,
        region: this.region,
        sinceVer: this.sinceVer,
        topoVer: this.topo?.version ?? -1,
        delta: delta ?? undefined,
        keys: this.sendingKeys,
        returns,
        returnFloor: returns[0]?.seq ?? this.returnSeq + 1,
        spent: this.spent,
        final: returnAll && !later,
        borrowSeq: this.borrowSeq,
        load: this.load.drain(),
        util: this.cpu.takeUtilization(),
        echo: this.heard && { leader: this.heard.leader, at: this.heard.at, held: sentAt - this.heard.got },
      });
    } catch {
      /* unreachable, or only the reply was lost */
    }
    const over = (reply as any)?.reason === "retired";
    if (over) {
      // A retired leader (its epoch was reset, or the object destroyed): there
      // is nobody left to deliver to. Stop too, in case our own retire was lost.
      this.retired = true;
      this.finish();
      return true;
    }
    const answered = typeof reply?.ver === "number";
    if (!answered || reply!.refused) {
      // Keep the deltas (a re-sent delta is harmless) and keep the returns
      // queued (the leader dedups them). Never put returned tokens back in the
      // share: the leader may already have pooled them.
      this.pending = this.joinAll([this.sending, this.pending]);
      this.pendingCount += count;
      this.pendingKeys = [...this.sendingKeys, ...this.pendingKeys];
      this.held = this.joinAll([this.held, this.offering]);
    }
    this.offering = this.sending = null;
    this.sendingKeys = [];
    if (!answered) return false;

    const r = reply!;
    if (!r.refused) {
      this.acked = sentThrough;
      this.journal.markSoft("acked"); // lost: the deltas are resent, which is harmless
    }
    this.journal.markSoft("returns"); // lost: resent, and the leader's floor ignores them
    if (r.leader !== this.leader) this.journal.markSoft("life"); // lost: the old leader forwards
    const settled = new Set(returns.map((x) => x.seq));
    this.returning = this.returning.filter((x) => !settled.has(x.seq));
    this.leader = r.leader;
    this.leaderSig = r.sig;
    if (r.topo) this.topo = r.topo;
    this.heard = { leader: r.leader, at: r.at, got: clock.now() };
    const resynced = this.needSync && this.sinceVer < 0;
    if (this.outdated()) {
      // Never join what a newer version wrote: our `join` may garble it or
      // throw. Every op is forwarded until this node restarts on newer code.
      this.needSync = true;
    } else {
      let theirs: unknown;
      try {
        theirs = this.schema.adopt(r.snapshot ?? r.delta, r.sig);
      } catch {
        this.needSync = true; // `migrate` threw: let the leader serve, and ask for everything again
        this.sinceVer = -1;
        return false;
      }
      if (r.snapshot !== undefined) {
        this.state = theirs;
        this.needSync = false;
        const own = this.unacked();
        if (own) this.joinState(clone(own));
      } else if (r.delta !== undefined) {
        this.joinState(theirs);
      }
    }
    this.sinceVer = r.ver;
    this.syncedAt = sentAt;
    this.leaderAge = r.age;
    if (resynced && !this.retired && this.deps.def.escrow) void this.refill(); // also fetches a grant the restart lost
    if (r.retire && !this.retired) void this.retire();
    return !r.refused && !later;
  }

  /**
   * Adaptive gossip: send every `gossipMs` while there is something to send or
   * readers are active; otherwise only a heartbeat every `idleGossipMs`. Empty
   * RPCs are what dominate the bill (research/implementation.md §3).
   */
  async tick(): Promise<void> {
    if (this.retired) return this.drain();
    const now = this.deps.clock.now();
    this.escrowRate.tick(now - this.lastTick);
    this.lastTick = now;
    const busy = (this.needSync && !this.outdated()) || this.pendingCount > 0 || this.pendingKeys.length > 0 || this.servedSinceGossip > 0;
    if (busy || now - this.syncedAt >= this.deps.config.idleGossipMs) await this.gossip();
  }

  // ---- idempotency keys ----------------------------------------------------

  /**
   * The leader is about to run a call with this key and asks whether we did.
   * If not, we promise (durably) that we never will: a first attempt that is
   * still on its way here will be forwarded instead.
   */
  private seek(m: { key: string; op: string }): { key: string; out: Outcome | null; op: string; a?: string } {
    const now = this.deps.clock.now();
    let rec = this.keys.get(m.key, now);
    if (!rec) {
      rec = this.keys.set(m.key, { op: m.op, out: null }, now);
      if (this.ready) this.journal.log({ n: this.logged, d: undefined, k: [[m.key, rec]] });
    }
    return { key: m.key, out: rec.out, op: rec.op, a: rec.a };
  }

  // ---- escrow --------------------------------------------------------------

  private demandPerSec(): number {
    return this.escrowRate.rates["x"] ?? 0;
  }

  private lowWater(): number {
    return Math.ceil((this.demandPerSec() * this.deps.config.escrow.lowWaterMs) / 1000);
  }

  /** Borrow from the leader. Concurrent callers share one request. */
  private refill(): Promise<void> {
    this.borrowing ??= this.borrowOnce().finally(() => (this.borrowing = null));
    return this.borrowing;
  }

  private async borrowOnce(): Promise<void> {
    const cfg = this.deps.config.escrow;
    if (this.retired || this.deps.clock.now() < this.exhaustedUntil) return;
    // `need` serves the largest waiting order; `want` everybody, and what is coming.
    const need = Math.max(0, Math.max(0, ...this.waiting) - this.share.count);
    const queued = this.waiting.reduce((a, b) => a + b, 0) - this.share.count;
    const want = Math.max(need, queued, cfg.minChunk, Math.ceil((this.demandPerSec() * cfg.horizonMs) / 1000));
    // The previous grant must be on disk first, or a restart would ask for it
    // again when the leader has already moved on.
    this.journal.harden();
    const seq = this.borrowSeq + 1;
    const msg = { seq, from: this.name, region: this.region, want, need };
    let res: { ranges: Range[]; exhausted: boolean; short?: boolean; leader: string; missing?: string } | undefined;
    for (let attempt = 0; !res && attempt < 3; attempt++) {
      try {
        res = await this.send(this.leader, "borrow", msg);
      } catch {
        await this.deps.clock.sleep(this.deps.config.gossipMs);
      }
    }
    this.incomplete = res ? (res.missing ?? "") : "the leader is unreachable"; // the next borrow asks for the same grant
    this.short = res?.short ?? false;
    if (!res?.ranges) return; // unreachable, or retired by a reset
    this.leader = res.leader;
    if (res.ranges.length > 0) {
      this.borrowSeq = seq;
      this.journal.markSoft("purse"); // lost: the grant is fetched again
    }
    // If we were retired meanwhile, retire() waits for this borrow and then
    // returns the whole share, these tokens included.
    this.share.addAll(res.ranges);
    if (res.ranges.length === 0 && res.exhausted) this.exhaustedUntil = this.deps.clock.now() + cfg.exhaustedBackoffMs;
  }

  /** The leader is short of tokens and asks for some back. */
  private release(fraction: number): { back: TokenReturn | null; earlier: TokenReturn[]; spent: number } {
    // Returns that a lost gossip carried are neither here nor in the pool: if
    // they were left out, the leader would take them for sold.
    const earlier = this.returning.slice();
    // Queued like any return: if this reply is lost, the next gossip resends it.
    const back = this.queueReturn(this.share.split(Math.ceil(this.share.count * fraction)));
    return clone({ back, earlier, spent: this.spent });
  }

  private report(): CopyReport {
    return clone({
      sig: this.schema.sig,
      delta: this.unacked() ?? undefined,
      keys: this.unsentKeys(),
      share: this.share.ranges,
      spent: this.spent,
      returning: this.returning,
      borrowSeq: this.borrowSeq,
      damage: this.damage,
    });
  }

  /** Give back what we will not need soon, so idle regions don't hoard tokens. */
  private excessShare(): Range[] {
    if (this.waiting.length) return [];
    if (this.outdated()) return this.share.split(this.share.count); // we forward every order
    const cfg = this.deps.config.escrow;
    const keep = Math.max(cfg.minChunk, Math.ceil((2 * this.demandPerSec() * cfg.horizonMs) / 1000));
    const extra = this.share.count - 2 * keep;
    return extra > 0 ? this.share.split(this.share.count - keep) : [];
  }

  // ---- lifecycle -----------------------------------------------------------

  /** Stop serving: finish queued work, then push deltas and return every token. `blank`: there was nothing to finish. */
  private async retire(): Promise<{ ok: true; blank?: boolean }> {
    if (!this.ready) {
      // Never initialised. The tombstone keeps a late `init` from starting it.
      this.retired = true;
      this.finish();
      return { ok: true, blank: true };
    }
    if (this.retired) return { ok: true };
    this.retired = true;
    this.journal.mark("life");
    // Tick until drained: it retries, and makes the host wake us if we restart first.
    this.deps.setTick(this.deps.config.idleGossipMs);
    void this.drainSoon();
    return { ok: true };
  }

  private async drainSoon(): Promise<void> {
    await this.deps.clock.sleep(this.cpu.queueMs() + 1);
    // The last round carries acknowledged sales and every token: retry it.
    for (let i = 0; i < 10 && !this.drained; i++) {
      if (i > 0) await this.deps.clock.sleep(this.deps.config.gossipMs);
      await this.drain().catch(() => {});
    }
    // If the leader is still unreachable, tick keeps trying, however long it takes.
  }

  /** One attempt at the final gossip round. */
  private drain(): Promise<void> {
    this.draining ??= this.drainOnce().finally(() => (this.draining = null));
    return this.draining;
  }

  private async drainOnce(): Promise<void> {
    if (this.borrowing) await this.borrowing.catch(() => {});
    if (this.gossiping) await this.gossiping;
    if (this.drained || !(await this.gossipOnce(true))) return;
    if (this.drained || this.unacked() || this.pendingKeys.length > 0 || this.returning.length > 0 || size(this.share.ranges) > 0) return;
    this.finish();
  }

  private finish() {
    this.drained = true;
    this.journal.tombstone();
    // A commit normally starts when something wants to leave the node. Nothing will.
    void this.journal.settled()?.catch(() => {});
    this.deps.setTick(null);
  }
}
