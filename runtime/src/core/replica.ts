/** What copies and the leader have in common: local state, a CPU, and serving reads and merges. */
import { VirtualCpu } from "./cpu.js";
import type { Ctx } from "./define.js";
import { DurableNode } from "./durable.js";
import { RateMeter } from "./events.js";
import { type Deps, type OpRequest, type Outcome, names } from "./node.js";

export abstract class Replica extends DurableNode {
  state: any;
  readonly region: string;
  readonly cpu: VirtualCpu;
  /** ops served here, by origin region (reported to the leader for placement). */
  readonly load = new RateMeter();

  constructor(name: string, deps: Deps) {
    super(name, deps);
    this.region = names.regionOf(name);
    this.state = deps.def.state();
    this.cpu = new VirtualCpu(deps.clock, deps.config.maxQueueMs);
  }

  protected ctx(req: OpRequest): Ctx {
    return { region: this.region, replica: this.name, origin: req.origin, now: this.deps.clock.now() };
  }

  protected abstract stalenessMs(): number;

  /** Join a delta into local state. Subclasses also record it for gossip. */
  protected abstract applyDelta(delta: unknown, from: string): void;

  protected serveRead(req: OpRequest): Outcome {
    const fn = this.deps.def.read![req.op]!;
    const stalenessMs = this.stalenessMs();
    const value = fn(this.state, req.args, { ...this.ctx(req), stalenessMs });
    return { ok: true, value, stalenessMs, served: this.name };
  }

  protected serveMerge(req: OpRequest): Outcome {
    const delta = this.deps.def.merge![req.op]!(this.state, req.args, this.ctx(req));
    this.applyDelta(delta, this.name);
    return { ok: true, value: null, served: this.name };
  }

  /** Spend tokens on an escrow op. `tokens` came from this replica's share or pool. */
  protected spendEscrow(req: OpRequest, tokens: number[]): Outcome {
    const op = this.deps.def.escrow!.ops[req.op]!;
    const { result, delta } = op.apply(this.state, req.args, tokens, this.ctx(req));
    this.applyDelta(delta, this.name);
    return { ok: true, value: result, served: this.name };
  }

  protected tokensFor(req: OpRequest): number {
    const take = this.deps.def.escrow!.ops[req.op]!.take ?? 1;
    return typeof take === "function" ? take(req.args) : take;
  }

  protected exhausted(req: OpRequest): Outcome {
    return { ok: true, value: this.deps.def.escrow!.ops[req.op]!.exhausted(req.args), served: this.name };
  }
}

export const overloaded: Outcome = { ok: false, reason: "overloaded" };
