/**
 * The baseline: the same object definition on one single-threaded node in the
 * home region, as an ordinary Durable Object would host it. Same virtual CPU
 * cost per op, same queue limit, same latency model. No copies, no gossip.
 */
import type { Clock, Rand } from "../../runtime/src/core/clock.js";
import { VirtualCpu } from "../../runtime/src/core/cpu.js";
import type { ElasticDef } from "../../runtime/src/core/define.js";
import { failure } from "../../runtime/src/core/errors.js";
import { Tokens } from "../../runtime/src/core/escrow.js";
import { type Config, type Outcome, clone } from "../../runtime/src/core/node.js";
import type { Latency } from "../../runtime/src/core/regions.js";

export class PlainObject {
  state: any;
  readonly pool = new Tokens();
  minted = 0;
  private seq = 0;
  private cpu: VirtualCpu;

  constructor(
    private def: ElasticDef,
    private deps: { clock: Clock; rand: Rand; latency: Latency; config: Config; jitter?: number },
  ) {
    this.cpu = new VirtualCpu(deps.clock, deps.config.maxQueueMs);
    this.state = def.state();
  }

  reset(params: unknown) {
    this.state = this.def.state();
    if (this.def.init) this.state = this.def.join(this.state, this.def.init(params));
    this.pool.ranges = [];
    this.minted = 0;
    if (this.def.escrow) this.mint(this.def.escrow.total(params));
  }

  private mint(n: number) {
    this.pool.add([this.minted, this.minted + n]);
    this.minted += n;
  }

  private leg(origin: string) {
    const base = this.deps.latency.oneWayMs(origin, this.deps.config.home);
    return this.deps.clock.sleep(base + this.deps.rand() * (this.deps.jitter ?? 0) * Math.max(base, 0.5));
  }

  async call(origin: string, op: string, args: unknown): Promise<Outcome> {
    const input = clone(args);
    await this.leg(origin);
    const cls = this.def.classOf(op);
    const out = cls
      ? await this.cpu.run(this.deps.config.cpuMs[cls], () => clone(this.exec(origin, op, input)))
      : { value: failure("unknown_op", "no", `unknown op ${op}`) as Outcome };
    await this.leg(origin);
    return out ? out.value : failure("overloaded", "no");
  }

  private exec(origin: string, op: string, args: any): Outcome {
    const { def } = this;
    const ctx = { region: this.deps.config.home, replica: "plain", origin, now: this.deps.clock.now() };
    let value: unknown = null;
    let delta: unknown;
    if (def.read?.[op]) value = def.read[op]!(this.state, args, { ...ctx, stalenessMs: 0, sinceSyncMs: 0 });
    else if (def.merge?.[op]) delta = def.merge[op]!(this.state, args, ctx);
    else if (def.exclusive?.[op]) {
      const seq = ++this.seq;
      const r = def.exclusive[op]!(this.state, args, { ...ctx, seq, mint: (n) => this.mint(n) });
      value = { result: r.result, seq };
      delta = r.delta;
    } else {
      const e = def.escrow!.ops[op]!;
      const n = typeof e.take === "function" ? e.take(args) : (e.take ?? 1);
      if (this.pool.count < n) value = e.exhausted(args);
      else {
        const r = e.apply(this.state, args, this.pool.take(n), ctx);
        value = r.result;
        delta = r.delta;
      }
    }
    if (delta !== undefined) this.state = def.join(this.state, delta);
    return { ok: true, value, served: "plain" };
  }
}
