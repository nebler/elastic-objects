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
 */
import { Tokens, type Range } from "./escrow.js";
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

export class Copy extends Replica {
  leader = "";
  private ready = false;
  private retired = false;
  private sinceVer = 0;
  private syncedAt = 0;
  private pending: unknown = null;
  private pendingCount = 0;
  private gossiping: Promise<void> | null = null;

  readonly share = new Tokens();
  private borrowing: Promise<void> | null = null;
  private exhaustedUntil = 0;
  private escrowRate = new RateMeter();
  private lastTick = 0;
  private servedSinceGossip = 0;
  private borrowSeq = 0;

  constructor(name: string, deps: Deps) {
    super(name, deps);
  }

  // ---- messages ------------------------------------------------------------

  async handle(method: string, args: any): Promise<unknown> {
    switch (method) {
      case "init": return this.init(args);
      case "op": return this.op(args);
      case "release": return this.release(args.fraction);
      case "flush": await this.gossip(); return { share: this.share.count };
      case "retire": return this.retire();
      default: throw new Error(`copy: unknown method ${method}`);
    }
  }

  /** Pre-copied snapshot from the leader. The copy is listed only after this returns. */
  private init(m: { leader: string; snapshot: unknown; ver: number; at: number }) {
    this.leader = m.leader;
    this.state = m.snapshot;
    this.sinceVer = m.ver;
    this.syncedAt = m.at;
    this.ready = true;
    this.lastTick = this.deps.clock.now();
    this.deps.setTick(this.deps.config.gossipMs);
    if (this.deps.def.escrow) void this.refill(0);
    return { ok: true };
  }

  async op(req: OpRequest): Promise<Outcome> {
    const cls = this.deps.def.classOf(req.op);
    if (!this.ready || this.retired || cls === "exclusive") return this.forward(req);
    if (cls === undefined) return { ok: false, reason: "error", detail: `unknown op ${req.op}` };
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
    if (this.share.count < n) return this.exhausted(req);
    const out = this.spendEscrow(req, this.share.take(n));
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
  }

  /** One gossip round with the leader. Concurrent callers share the round. */
  gossip(): Promise<void> {
    this.gossiping ??= this.gossipOnce().finally(() => (this.gossiping = null));
    return this.gossiping;
  }

  private async gossipOnce(returnAll = false): Promise<void> {
    this.servedSinceGossip = 0;
    const delta = this.pending;
    const count = this.pendingCount;
    this.pending = null;
    this.pendingCount = 0;
    const returned = returnAll ? this.share.split(this.share.count) : this.excessShare();
    let reply: GossipReply;
    try {
      reply = await this.deps.net.call(this.region, this.leader, "gossip", {
        from: this.name,
        region: this.region,
        sinceVer: this.sinceVer,
        delta,
        returned,
        share: this.share.count,
        load: this.load.drain(),
        util: this.cpu.takeUtilization(),
      });
    } catch {
      // Leader unreachable: keep the deltas and tokens for the next round.
      if (delta) this.applyPendingBack(delta, count);
      this.share.addAll(returned);
      return;
    }
    this.leader = reply.leader;
    const { def } = this.deps;
    if (reply.snapshot !== undefined) {
      this.state = reply.snapshot;
      if (this.pending) this.state = def.join(this.state, clone(this.pending));
    } else if (reply.delta) {
      this.state = def.join(this.state, reply.delta);
    }
    this.sinceVer = reply.ver;
    this.syncedAt = reply.at;
    if (reply.retire && !this.retired) void this.retire();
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
    if (this.retired) return;
    const now = this.deps.clock.now();
    this.escrowRate.tick(now - this.lastTick);
    this.lastTick = now;
    const busy = this.pendingCount > 0 || this.servedSinceGossip > 0;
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
    if (this.deps.clock.now() < this.exhaustedUntil) return;
    const want = Math.max(need, cfg.minChunk, Math.ceil((this.demandPerSec() * cfg.horizonMs) / 1000));
    // The request id makes a retried borrow return the original grant instead of a second one.
    const msg = { id: `${this.name}#${++this.borrowSeq}`, from: this.name, region: this.region, want };
    let res: { ranges: Range[]; exhausted: boolean; leader: string } | undefined;
    for (let attempt = 0; !res && attempt < 3; attempt++) {
      try {
        res = await this.deps.net.call(this.region, this.leader, "borrow", msg);
      } catch {
        await this.deps.clock.sleep(this.deps.config.gossipMs);
      }
    }
    if (!res) return;
    this.leader = res.leader;
    if (this.retired) {
      // Retired while borrowing: hand the tokens straight back.
      await this.deps.net.call(this.region, this.leader, "gossip", { from: this.name, region: this.region, sinceVer: this.sinceVer, returned: res.ranges, share: 0 });
      return;
    }
    this.share.addAll(res.ranges);
    if (res.ranges.length === 0 && res.exhausted) this.exhaustedUntil = this.deps.clock.now() + cfg.exhaustedBackoffMs;
  }

  /** The leader is short of tokens and asks for some back. */
  private release(fraction: number): { ranges: Range[] } {
    return { ranges: this.share.split(Math.ceil(this.share.count * fraction)) };
  }

  /** Give back what we will not need soon, so idle regions don't hoard tokens. */
  private excessShare(): Range[] {
    const cfg = this.deps.config.escrow;
    const keep = Math.max(cfg.minChunk, Math.ceil((2 * this.demandPerSec() * cfg.horizonMs) / 1000));
    const extra = this.share.count - 2 * keep;
    return extra > 0 ? this.share.split(this.share.count - keep) : [];
  }

  // ---- lifecycle -----------------------------------------------------------

  /** Stop serving: drain queued work, then push deltas and return every token. */
  private async retire(): Promise<{ ok: true }> {
    if (this.retired) return { ok: true };
    this.retired = true;
    this.deps.setTick(null);
    await this.deps.clock.sleep(this.cpu.queueMs() + 1);
    if (this.borrowing) await this.borrowing.catch(() => {});
    if (this.gossiping) await this.gossiping;
    await this.gossipOnce(true);
    return { ok: true };
  }
}
