/**
 * The baseline: the same object definition on one single-threaded node in the
 * home region, as an ordinary Durable Object would host it. Same virtual CPU
 * cost per op, same queue limit, same latency model. No copies, no gossip.
 */
import type { Clock, Rand } from "../../runtime/src/core/clock.js";
import { VirtualCpu } from "../../runtime/src/core/cpu.js";
import { type Elastic, type Methods, settled } from "../../runtime/src/core/elastic.js";
import { ElasticError } from "../../runtime/src/core/errors.js";
import { Till, Tokens } from "../../runtime/src/core/escrow.js";
import type { Shape } from "../../runtime/src/core/fields.js";
import { detach } from "../../runtime/src/core/guard.js";
import { type Config, clone } from "../../runtime/src/core/node.js";
import type { Latency } from "../../runtime/src/core/regions.js";
import type { Stub } from "../../runtime/src/core/typed.js";

export class PlainObject<S extends Shape, P, M extends Methods> {
  private state: any;
  private pools = new Map<string, { tokens: Tokens; minted: number; spent: number }>();
  private seq = 0;
  private cpu: VirtualCpu;

  constructor(
    private def: Elastic<S, P, M>,
    private deps: { clock: Clock; rand: Rand; latency: Latency; config: Config; jitter?: number },
  ) {
    this.cpu = new VirtualCpu(deps.clock, deps.config.maxQueueMs);
  }

  reset(params: P) {
    const { core } = this.def;
    this.state = core.state();
    this.pools.clear();
    this.commit((till) => ({ delta: core.init(params, till) }));
  }

  private pool(name: string) {
    let p = this.pools.get(name);
    if (!p) this.pools.set(name, (p = { tokens: new Tokens(), minted: 0, spent: 0 }));
    return p;
  }

  /** Every unit there is, is here: a `take` that finds too few gets null at once. */
  private commit(run: (till: Till) => { result?: unknown; delta?: unknown }): unknown {
    const till = new Till(
      { count: (p) => this.pool(p).tokens.count, peek: (p, n, skip) => this.pool(p).tokens.peek(n, skip), room: () => Number.MAX_SAFE_INTEGER, leased: () => true },
      { get: () => 0 },
    );
    const { result, delta } = run(till);
    till.close();
    if (delta !== undefined) this.state = this.def.core.join(this.state, detach(delta));
    for (const [name, n] of till.taken) (this.pool(name).tokens.take(n), (this.pool(name).spent += n));
    for (const [name, n] of till.puts) {
      const p = this.pool(name);
      p.tokens.add([p.minted, p.minted + n]);
      p.minted += n;
    }
    return result;
  }

  private leg(origin: string) {
    const base = this.deps.latency.oneWayMs(origin, this.deps.config.home);
    return this.deps.clock.sleep(base + this.deps.rand() * (this.deps.jitter ?? 0) * Math.max(base, 0.5));
  }

  async call(origin: string, op: string, args: unknown): Promise<unknown> {
    const { core } = this.def;
    const input = clone(args);
    await this.leg(origin);
    const ctx = () => ({ region: this.deps.config.home, replica: "plain", origin, now: this.deps.clock.now() });
    const cls = core.classOf(op)!;
    const out = await this.cpu.run(this.deps.config.cpuMs[cls], () =>
      detach(cls === "read" ? core.read(op, this.state, input, { ...ctx(), stalenessMs: 0, sinceSyncMs: 0 }) : this.commit((till) => core.write(op, this.state, input, { ...ctx(), seq: ++this.seq }, till)), false),
    );
    await this.leg(origin);
    if (!out) throw new ElasticError("overloaded", "too much queued work");
    return out.value;
  }

  /** The same typed calls as the elastic client gives. No message is ever lost here, so a key has nothing to do. */
  get(region: string): Stub<M> {
    return Object.fromEntries(Object.keys(this.def.methods).map((m) => [m, (args: unknown) => this.call(region, m, args)])) as Stub<M>;
  }

  audit() {
    const quantities = Object.fromEntries([...this.pools].map(([name, p]) => [name, { pool: p.tokens.count, shares: {}, minted: p.minted, spent: p.spent }]));
    return { state: settled(this.def, this.state), quantities };
  }
}
