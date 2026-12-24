/**
 * A copy: one regional replica of the object.
 *
 *  - Reads are served from local state (leader snapshot + own deltas). If the
 *    snapshot is older than `maxStalenessMs` the copy syncs first, so reads
 *    have *bounded* staleness.
 *  - Merges are joined locally and buffered; every `gossipMs` the buffer is
 *    sent to the leader, which answers with everyone else's deltas.
 *  - Escrow ops spend the copy's own share of tokens. When the share runs low
 *    the copy borrows more from the leader, ahead of time if it can.
 *  - Exclusive ops are forwarded to the leader (routers normally send them
 *    there directly).
 *
 * Durability: a copy persists only what nobody else has, i.e. its own deltas
 * until the leader has acknowledged them, its token share, and the tokens it
 * is handing back. The rest of its state belongs to the leader. After a
 * restart it therefore syncs with the leader before it serves anything.
 */
import { Tokens, type Range } from "./escrow.js";
import type { TokenReturn } from "./leader.js";
import { RateMeter } from "./events.js";
import { type Deps, type OpRequest, type Outcome, clone } from "./node.js";
import { Replica, overloaded } from "./replica.js";

export interface GossipReply {
  ver: number;
  at: number;
  leader: string;
  delta?: unknown;
  snapshot?: unknown;
  /** The leader no longer lists this copy: stop. */
  retire?: boolean;
}

/** What the leader learns from a `report`: enough to place every token and see every sale. */
export interface CopyReport {
  /** Own deltas the leader may not have yet. */
  delta: unknown;
  share: Range[];
  returning: TokenReturn[];
  /** Last grant added to the share; a later one is still on its way. */
  borrowSeq: number;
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
  private syncedAt = 0;
  private pending: unknown = null;
  private pendingCount = 0;
  /** The delta of the gossip round in flight (null if none, or if it failed). */
  private sending: unknown = null;
  /** Own deltas are numbered; those up to `acked` are in the leader's durable state. */
  private logged = 0;
  private acked = 0;
  private gossiping: Promise<void> | null = null;

  readonly share = new Tokens();
  private borrowing: Promise<void> | null = null;
  private exhaustedUntil = 0;
  /** The last borrow got no answer at all. */
  private leaderSilent = false;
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
      purse: () => ({ share: this.share.ranges, borrowSeq: this.borrowSeq }),
      returns: () => ({ returning: this.returning, returnSeq: this.returnSeq }),
      acked: () => this.acked,
    };
  }

  /** Own deltas not yet acknowledged, and the number of the last one. */
  protected base() {
    return { pending: this.unacked(), count: this.pendingCount, logged: this.logged };
  }

  private unacked(): unknown {
    const { def } = this.deps;
    let acc: unknown = null;
    for (const d of [this.sending, this.pending]) if (d) acc = def.join(acc ?? def.state(), d);
    return acc;
  }

  protected async recover() {
    const rec = await this.journal.load();
    if (!rec) return;
    const { life, purse, returns, acked } = rec.sections;
    ({ leader: this.leader, ready: this.ready, retired: this.retired, drained: this.drained } = life);
    if (!this.ready || this.drained) return;
    const { def, config, clock, setTick } = this.deps;
    this.share.ranges = purse.share;
    this.borrowSeq = purse.borrowSeq;
    this.returning = returns.returning;
    this.returnSeq = returns.returnSeq;
    this.acked = acked;
    // Replaying an acknowledged delta is harmless, so a checkpoint base is
    // always joined, and entries only if they are not known to be delivered.
    this.pending = rec.base.pending;
    this.pendingCount = rec.base.count;
    this.logged = rec.base.logged;
    for (const e of rec.entries as { n: number; d: unknown }[]) {
      this.logged = e.n;
      if (e.n <= acked) continue;
      this.pending = def.join(this.pending ?? def.state(), e.d);
      this.pendingCount++;
    }
    if (this.pending) this.state = def.join(this.state, clone(this.pending));
    this.needSync = true;
    this.sinceVer = -1; // ask for a full snapshot
    this.lastTick = clock.now();
    setTick(this.retired ? config.idleGossipMs : config.gossipMs);
  }

  // ---- messages ------------------------------------------------------------

  protected async dispatch(method: string, args: any): Promise<unknown> {
    switch (method) {
      case "init": return this.init(args);
      case "op": return this.op(args);
      case "release": return this.release(args.fraction);
      case "flush": await this.gossip(); return { share: this.share.count };
      case "report": return this.report();
      case "retire": return this.retire();
      default: throw new Error(`copy: unknown method ${method}`);
    }
  }

  /** Pre-copied snapshot from the leader. The copy is listed only after this returns. */
  private init(m: { leader: string; snapshot: unknown; ver: number; at: number }) {
    if (this.ready || this.retired) return { ok: true }; // a resent init must not undo anything
    this.leader = m.leader;
    this.state = m.snapshot;
    this.sinceVer = m.ver;
    this.syncedAt = m.at;
    this.ready = true;
    this.journal.mark("life");
    this.lastTick = this.deps.clock.now();
    this.deps.setTick(this.deps.config.gossipMs);
    if (this.deps.def.escrow) void this.refill(0);
    return { ok: true };
  }

  async op(req: OpRequest): Promise<Outcome> {
    const cls = this.deps.def.classOf(req.op);
    if (!this.ready && !this.leader) return { ok: false, reason: "retired" }; // never initialised: stale route
    if (!this.ready || this.retired || cls === "exclusive") return this.forward(req);
    if (cls === undefined) return { ok: false, reason: "error", detail: `unknown op ${req.op}` };
    if (this.needSync) {
      // Our own acknowledged deltas live at the leader. Serving without them
      // would reuse their counter slots, so sync first or let the leader serve.
      await Promise.race([this.gossip(), this.deps.clock.sleep(this.deps.config.maxStalenessMs / 4)]);
      if (this.needSync || this.retired) return this.forward(req);
    }
    if (cls === "merge" && this.pendingCount >= this.deps.config.maxPendingDeltas) return overloaded;

    const slot = await this.cpu.run(this.deps.config.cpuMs[cls], () => true);
    if (!slot) return overloaded;
    this.load.add(req.origin);
    this.servedSinceGossip++;

    if (cls === "read") {
      // Too stale: sync first, but never hold a read longer than a quarter of
      // the bound; if the leader is slow the reply says how stale it is.
      if (this.stalenessMs() > this.deps.config.maxStalenessMs) {
        await Promise.race([this.gossip(), this.deps.clock.sleep(this.deps.config.maxStalenessMs / 4)]);
      }
      return this.serveRead(req);
    }
    if (cls === "merge") return this.serveMerge(req);
    return this.escrowOp(req);
  }

  private async escrowOp(req: OpRequest): Promise<Outcome> {
    const n = this.tokensFor(req);
    this.escrowRate.add("x", n);
    for (let attempt = 0; this.share.count < n && attempt < 2; attempt++) {
      if (this.deps.clock.now() < this.exhaustedUntil) break;
      await this.refill(n);
      if (this.retired) return this.forward(req);
    }
    if (this.share.count < n) {
      // "Sold out" is the leader's to say. If it did not answer, refuse instead: the op did not run.
      if (this.leaderSilent) return { ok: false, reason: "overloaded", detail: "no tokens left here and the leader is unreachable" };
      return this.exhausted(req);
    }
    const out = this.spendEscrow(req, this.share.take(n));
    this.journal.mark("purse"); // the sale and the spent token share one commit
    if (this.share.count < this.lowWater()) void this.refill(0);
    return out;
  }

  private forward(req: OpRequest): Promise<Outcome> {
    return this.deps.net.call(this.region, this.leader, "op", req);
  }

  // ---- state and gossip ----------------------------------------------------

  protected stalenessMs(): number {
    return Math.max(0, this.deps.clock.now() - this.syncedAt);
  }

  protected applyDelta(delta: unknown): void {
    const { def } = this.deps;
    this.state = def.join(this.state, delta);
    this.pending = def.join(this.pending ?? def.state(), delta);
    this.pendingCount++;
    this.journal.log({ n: ++this.logged, d: delta });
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

  /** One round. Returns false if the leader could not be reached. */
  private async gossipOnce(returnAll = false): Promise<boolean> {
    this.servedSinceGossip = 0;
    const delta = this.pending;
    const count = this.pendingCount;
    const sentThrough = this.logged;
    this.sending = delta;
    this.pending = null;
    this.pendingCount = 0;
    this.queueReturn(returnAll ? this.share.split(this.share.count) : this.excessShare());
    const returns = this.returning.slice();
    let reply: GossipReply;
    try {
      reply = await this.deps.net.call(this.region, this.leader, "gossip", {
        from: this.name,
        region: this.region,
        sinceVer: this.sinceVer,
        delta,
        returns,
        returnFloor: returns[0]?.seq ?? this.returnSeq + 1,
        share: this.share.count,
        final: returnAll,
        borrowSeq: this.borrowSeq,
        load: this.load.drain(),
        util: this.cpu.takeUtilization(),
      });
    } catch {
      // Leader unreachable, or only the reply was lost: keep the deltas (a
      // re-sent delta is harmless) and keep the returns queued (the leader
      // dedups them). Never put returned tokens back in the share: the
      // leader may already have pooled them.
      if (delta) this.applyPendingBack(delta, count);
      this.sending = null;
      return false;
    }
    this.sending = null;
    if (typeof reply?.ver !== "number") {
      // A retired leader (its epoch was reset) answers { ok: false }: there is
      // nobody left to deliver to. Stop too, in case our own retire was lost.
      this.retired = this.drained = true;
      this.journal.mark("life");
      this.deps.setTick(null);
      return true;
    }
    this.acked = sentThrough;
    this.journal.markSoft("acked"); // lost: the deltas are resent, which is harmless
    this.journal.markSoft("returns"); // lost: resent, and the leader's floor ignores them
    if (reply.leader !== this.leader) this.journal.markSoft("life"); // lost: the old leader forwards
    const acked = new Set(returns.map((r) => r.seq));
    this.returning = this.returning.filter((r) => !acked.has(r.seq));
    this.leader = reply.leader;
    const { def } = this.deps;
    let resynced = false;
    if (reply.snapshot !== undefined) {
      this.state = reply.snapshot;
      resynced = this.needSync;
      this.needSync = false;
      if (this.pending) this.state = def.join(this.state, clone(this.pending));
    } else if (reply.delta) {
      this.state = def.join(this.state, reply.delta);
    }
    this.sinceVer = reply.ver;
    this.syncedAt = reply.at;
    if (resynced && !this.retired && def.escrow) void this.refill(0); // also fetches a grant the restart lost
    if (reply.retire && !this.retired) void this.retire();
    return true;
  }

  private applyPendingBack(delta: unknown, count: number) {
    const { def } = this.deps;
    this.pending = def.join(this.pending ?? def.state(), delta);
    this.pendingCount += count;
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
    const busy = this.needSync || this.pendingCount > 0 || this.servedSinceGossip > 0;
    if (busy || now - this.syncedAt >= this.deps.config.idleGossipMs) await this.gossip();
  }

  // ---- escrow --------------------------------------------------------------

  private demandPerSec(): number {
    return this.escrowRate.rates["x"] ?? 0;
  }

  private lowWater(): number {
    return Math.ceil((this.demandPerSec() * this.deps.config.escrow.lowWaterMs) / 1000);
  }

  /** Borrow from the leader. Concurrent callers share one request. */
  private refill(need: number): Promise<void> {
    this.borrowing ??= this.borrowOnce(need).finally(() => (this.borrowing = null));
    return this.borrowing;
  }

  private async borrowOnce(need: number): Promise<void> {
    const cfg = this.deps.config.escrow;
    if (this.retired || this.deps.clock.now() < this.exhaustedUntil) return;
    const want = Math.max(need, cfg.minChunk, Math.ceil((this.demandPerSec() * cfg.horizonMs) / 1000));
    // The previous grant must be on disk first, or a restart would ask for it
    // again when the leader has already moved on.
    this.journal.harden();
    const seq = this.borrowSeq + 1;
    const msg = { id: `${this.name}#${seq}`, seq, from: this.name, region: this.region, want };
    let res: { ranges: Range[]; exhausted: boolean; leader: string } | undefined;
    for (let attempt = 0; !res && attempt < 3; attempt++) {
      try {
        res = await this.deps.net.call(this.region, this.leader, "borrow", msg);
      } catch {
        await this.deps.clock.sleep(this.deps.config.gossipMs);
      }
    }
    this.leaderSilent = !res; // the next borrow asks for the same grant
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
  private release(fraction: number): TokenReturn | null {
    // Queued like any return: if this reply is lost, the next gossip resends it.
    return this.queueReturn(this.share.split(Math.ceil(this.share.count * fraction)));
  }

  private report(): CopyReport {
    return { delta: this.unacked(), share: this.share.ranges, returning: this.returning, borrowSeq: this.borrowSeq };
  }

  /** Give back what we will not need soon, so idle regions don't hoard tokens. */
  private excessShare(): Range[] {
    const cfg = this.deps.config.escrow;
    const keep = Math.max(cfg.minChunk, Math.ceil((2 * this.demandPerSec() * cfg.horizonMs) / 1000));
    const extra = this.share.count - 2 * keep;
    return extra > 0 ? this.share.split(this.share.count - keep) : [];
  }

  // ---- lifecycle -----------------------------------------------------------

  /** Stop serving: finish queued work, then push deltas and return every token. */
  private async retire(): Promise<{ ok: true }> {
    if (this.retired) return { ok: true };
    this.retired = true;
    this.journal.mark("life");
    // Tick until drained: it retries, and makes the host wake us if we restart first.
    this.deps.setTick(this.deps.config.idleGossipMs);
    await this.deps.clock.sleep(this.cpu.queueMs() + 1);
    // The last round carries acknowledged sales and every token: retry it.
    for (let i = 0; i < 10 && !this.drained; i++) {
      if (i > 0) await this.deps.clock.sleep(this.deps.config.gossipMs);
      await this.drain();
    }
    // If the leader is still unreachable, tick keeps trying, however long it takes.
    return { ok: true };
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
    if (this.drained || this.pendingCount > 0 || this.returning.length > 0 || this.share.count > 0) return;
    this.drained = true;
    this.journal.checkpoint(); // now nearly empty: a tombstone
    this.deps.setTick(null);
  }
}
