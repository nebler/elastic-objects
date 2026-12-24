/** What all three node kinds share: recovery before the first message, and the output gate around every one. */
import { Journal } from "./journal.js";
import type { Deps } from "./node.js";

export abstract class DurableNode {
  protected readonly deps: Deps;
  readonly journal: Journal;
  private booted = false;
  private booting: Promise<void> | null = null;

  constructor(
    readonly name: string,
    deps: Deps,
  ) {
    this.journal = new Journal(
      deps.storage,
      deps.clock,
      deps.config,
      { sections: this.sections(), base: () => this.base() },
      (e) => deps.fatal?.(e),
    );
    const net = this.journal.gate(deps.net);
    this.deps = Object.create(deps, { net: { value: net } });
  }

  /** Control sections of the durable image. Called once, before fields exist: return closures only. */
  protected abstract sections(): Record<string, () => unknown>;
  protected abstract base(): unknown;
  /** Reload the durable image, if any, and resume whatever was under way. */
  protected abstract recover(): Promise<void>;
  protected abstract dispatch(method: string, args: any): Promise<unknown>;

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
    if (!this.booted) await this.wake();
    return this.journal.release(await this.dispatch(method, args));
  }

  /** Wait before the `n`th retry of a message: exponential, at most a second. */
  protected backoff(n: number): Promise<void> {
    return this.deps.clock.sleep(Math.min(1000, this.deps.config.gossipMs * 2 ** Math.min(n, 10)));
  }
}
