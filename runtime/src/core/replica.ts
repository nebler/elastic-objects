/** What copies and the leader have in common: local state, a CPU, and running the object's own methods. */
import { VirtualCpu } from "./cpu.js";
import type { Ctx } from "./define.js";
import { DurableNode } from "./durable.js";
import { ElasticError, type Failure, failure, failureOf } from "./errors.js";
import { MAX_TAKE, quantity } from "./escrow.js";
import { RateMeter } from "./events.js";
import { detach, readonly } from "./guard.js";
import { KeyTable, type KeyEntry, type KeyRecord, fingerprint, replay } from "./keys.js";
import { type Deps, type OpRequest, type Outcome, type Reply, type Topology, names } from "./node.js";

/** Reported when the age of the state has no known bound, e.g. right after a restart. */
export const STALE_UNKNOWN = 2 ** 31;

export abstract class Replica extends DurableNode {
  state: any;
  readonly cpu: VirtualCpu;
  /** ops served here, by origin region (reported to the leader for placement). */
  readonly load = new RateMeter();
  /** Answers already given, by idempotency key. */
  protected readonly keys: KeyTable;
  /** Set when a bug in the object's `join` may have left `state` half changed. */
  protected damage: string | null = null;
  private readonly id: string;

  constructor(name: string, deps: Deps) {
    super(name, deps);
    this.id = names.parse(name).id;
    this.state = deps.def.state();
    this.cpu = new VirtualCpu(deps.clock, deps.config.maxQueueMs);
    this.keys = new KeyTable(deps.config.keys);
  }

  protected ctx(req: OpRequest): Ctx {
    return { region: this.region, replica: this.name, origin: req.origin, now: this.deps.clock.now(), id: this.id, key: req.key };
  }

  /** `stale`: bound on what a read may miss. `sync`: time since the last contact with the leader. */
  protected abstract age(): { stale: number; sync: number };
  /** The newest topology this node knows. */
  protected abstract topology(): Topology | null;

  /**
   * Join a delta into local state and record it for gossip and in the
   * journal, together with the keys it answers. Throws only if nothing changed.
   */
  protected abstract applyDelta(delta: unknown, from: string, keys?: KeyEntry[]): void;

  /** Join into state. If the author's `join` throws half way, memory cannot be trusted any more. */
  protected joinState(delta: unknown): void {
    try {
      this.state = this.schema.join(this.state, delta);
    } catch (e) {
      this.damage = `join threw: ${e}`;
      const durable = this.journal.enabled;
      const err = new ElasticError("threw", this.damage, durable ? "no" : "unknown");
      if (durable) this.deps.fatal?.(err); // nothing was journaled: start again from the disk
      throw err;
    }
  }

  protected serveRead(req: OpRequest): Outcome {
    const { stale, sync } = this.age();
    const at = { stalenessMs: Math.min(STALE_UNKNOWN, stale), sinceSyncMs: Math.min(STALE_UNKNOWN, sync) };
    try {
      const value = this.deps.def.read![req.op]!(readonly(this.state), req.args, { ...this.ctx(req), ...at });
      return { ok: true, value: detach(settled(value, req.op), false), ...at, served: this.name };
    } catch (e) {
      return this.threw(e);
    }
  }

  /**
   * Run one method as a transaction. Everything that can fail happens first,
   * on copies: the handler, copying what it returned, a trial join. Then the
   * delta, the key and `commit` (tokens, mints, seq) take effect in one
   * synchronous step, which the journal writes as one atomic row.
   */
  protected transact(req: OpRequest, run: () => { result: unknown; delta?: unknown }, commit?: () => void): Outcome {
    let out: Outcome;
    let delta: unknown;
    try {
      const r = settled(run(), req.op);
      out = { ok: true, value: detach(settled(r.result, req.op), req.key !== undefined), served: this.name };
      delta = r.delta === undefined || r.delta === null ? undefined : this.schema.sparse(detach(settled(r.delta, req.op)));
      if (delta !== undefined) this.schema.check(delta);
    } catch (e) {
      return this.threw(e);
    }
    const now = this.deps.clock.now();
    const rec: KeyRecord = { op: req.op, at: now, out };
    if (req.key !== undefined) rec.a = fingerprint(req.args);
    const keys: KeyEntry[] | undefined = req.key === undefined ? undefined : [[req.key, rec]];
    try {
      if (delta !== undefined || keys) this.applyDelta(delta, this.name, keys);
    } catch (e) {
      return failureOf(e);
    }
    if (keys) this.keys.set(req.key!, rec, now);
    commit?.();
    return out;
  }

  private threw(e: unknown): Failure {
    const x = ElasticError.from(e);
    return x ? failure(x.code, "no", x.message) : failure("threw", "no", String(e));
  }

  protected serveMerge(req: OpRequest): Outcome {
    return this.transact(req, () => ({ result: null, delta: this.deps.def.merge![req.op]!(readonly(this.state), req.args, this.ctx(req)) }));
  }

  /** Spend `n` tokens on an escrow op. They leave `purse` only if it succeeds. */
  protected spendEscrow(req: OpRequest, purse: { peek(n: number): number[]; take(n: number): number[] }, n: number, commit: () => void): Outcome {
    const op = this.deps.def.escrow!.ops[req.op]!;
    return this.transact(
      req,
      () => op.apply(readonly(this.state), req.args, purse.peek(n), this.ctx(req)),
      () => (purse.take(n), commit()),
    );
  }

  /** How many tokens an op wants, or why it cannot run. */
  protected tokensFor(req: OpRequest): number | Failure {
    try {
      const take = this.deps.def.escrow!.ops[req.op]!.take ?? 1;
      return quantity(typeof take === "function" ? take(req.args) : take, `${req.op}: the number of units`, 1, MAX_TAKE);
    } catch (e) {
      return this.threw(e);
    }
  }

  protected exhausted(req: OpRequest): Outcome {
    return this.transact(req, () => ({ result: this.deps.def.escrow!.ops[req.op]!.exhausted(req.args) }));
  }

  /** The recorded answer for this op's key, if there is one. */
  protected answered(req: OpRequest): KeyRecord | undefined {
    return req.key === undefined ? undefined : this.keys.get(req.key, this.deps.clock.now());
  }

  protected replay(rec: KeyRecord, req: OpRequest): Outcome {
    return replay(rec, req);
  }

  /** Tell a router whose topology is older than ours what we know, on the back of its answer. */
  protected hint(out: Reply, req: OpRequest): Reply {
    const t = req.tv && !out.topo ? this.topology() : null;
    if (!t || !t.leader.name || t.epoch < req.tv![0] || (t.epoch === req.tv![0] && t.version <= req.tv![1])) return out;
    return { ...out, topo: t };
  }
}

/** An async method would run past its transaction. */
function settled<T>(v: T, op: string): T {
  if (typeof (v as any)?.then === "function") {
    (v as any).then(undefined, () => {}); // nobody waits for it: keep its failure quiet
    throw new ElasticError("threw", `${op} returned a promise: methods must be synchronous`);
  }
  return v;
}
