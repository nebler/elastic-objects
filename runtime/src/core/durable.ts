/** What all three node kinds share: the checks in front of every message, recovery before the first, and the output gate around every one. */
import { within } from "./clock.js";
import { PROTOCOL, type Meta, admit, open, seal, tokenOf } from "./envelope.js";
import { ElasticError, failure, failureOf } from "./errors.js";
import { Journal } from "./journal.js";
import { type Deps, names } from "./node.js";
import { Schema, type Sig } from "./schema.js";

export abstract class DurableNode {
  readonly journal: Journal;
  readonly region: string;
  protected readonly schema: Schema;
  private booted = false;
  private booting: Promise<void> | null = null;

  constructor(
    readonly name: string,
    protected readonly deps: Deps,
  ) {
    this.region = names.regionOf(name);
    this.schema = new Schema(deps.def);
    this.journal = new Journal(
      deps.storage,
      deps.clock,
      deps.config,
      { sections: this.sections(), base: () => this.base(), sig: this.schema.sig },
      (e) => deps.fatal?.(e),
    );
  }

  /** Control sections of the durable image. Called once, before fields exist: return closures only. */
  protected abstract sections(): Record<string, () => unknown>;
  protected abstract base(): unknown;
  /** Reload the durable image, if any, and resume whatever was under way. */
  protected abstract recover(): Promise<void>;
  protected abstract dispatch(method: string, args: any, meta: Meta): Promise<unknown>;

  wake(): Promise<void> {
    this.booting ??= this.recover().then(
      () => void (this.booted = true),
      (e) => {
        this.booting = null; // e.g. a failed read: the next message tries again
        throw e;
      },
    );
    return this.booting;
  }

  async handle(method: string, args: any): Promise<unknown> {
    const { msg, meta } = open(args);
    try {
      admit(meta, this.deps.secret);
      if (!this.booted) await this.wake();
    } catch (e) {
      if (method !== "op") throw e;
      return ElasticError.from(e) ? failureOf(e) : failure("storage", "no", String(e));
    }
    return this.journal.release(await this.dispatch(method, msg, meta));
  }

  /**
   * Send a message to another node: held until every change made so far is on
   * disk, stamped with who we are, and given up after `ms`. A timeout is
   * ambiguous like any lost reply, so all internal messages are idempotent.
   * `sig` keeps the original sender's schema on a forwarded message.
   */
  protected async send<T = any>(to: string, method: string, args?: unknown, o: { ms?: number; sig?: Sig } = {}): Promise<T> {
    const { net, clock, config, secret } = this.deps;
    const a = tokenOf(secret);
    const body = seal(await this.journal.release(args), { p: PROTOCOL, s: o.sig ?? this.schema.sig, ...(a === undefined ? {} : { a }) });
    return within(clock, o.ms ?? config.rpcTimeoutMs, net.call<T>(this.region, to, method, body), `${method} → ${to}`);
  }

  /** Wait before the `n`th retry of a message: exponential, at most a second. */
  protected backoff(n: number): Promise<void> {
    return this.deps.clock.sleep(Math.min(1000, this.deps.config.gossipMs * 2 ** Math.min(n, 10)));
  }
}
