import type { Clock } from "./clock.js";

/**
 * A virtual CPU: models one single-threaded object that spends `costMs` per op.
 *
 * We do not burn real CPU, because locally every object shares one process and
 * one thread; burning would make N copies no faster than one. Instead each op
 * reserves a slot on a virtual timeline and waits until its slot ends. That
 * gives each object a fixed capacity (1000 / costMs ops/s) and a FIFO queue,
 * which is what a real Durable Object has.
 *
 * Backpressure: if the queue already holds more than `maxQueueMs` of work the
 * op is rejected at once with "overloaded", like a DO with a too-deep queue.
 */
export class VirtualCpu {
  private busyUntil = 0;
  private busyMsInWindow = 0;
  private windowStart: number;

  constructor(
    private clock: Clock,
    public maxQueueMs: number,
  ) {
    this.windowStart = clock.now();
  }

  /** Queue delay a new op would see right now, in ms. */
  queueMs(): number {
    return Math.max(0, this.busyUntil - this.clock.now());
  }

  /**
   * Run `fn` after `costMs` of virtual work. Ops run in arrival order.
   * Returns `undefined` (and does not run `fn`) if the op is rejected.
   */
  async run<T>(costMs: number, fn: () => T): Promise<{ value: T } | undefined> {
    const now = this.clock.now();
    const start = Math.max(now, this.busyUntil);
    if (start - now > this.maxQueueMs) return undefined;
    this.busyUntil = start + costMs;
    this.busyMsInWindow += costMs;
    if (this.busyUntil > now) await this.clock.sleep(this.busyUntil - now);
    return { value: fn() };
  }

  /** Fraction of time busy since the last call (0..1+). Resets the window. */
  takeUtilization(): number {
    const now = this.clock.now();
    const span = Math.max(1, now - this.windowStart);
    const u = this.busyMsInWindow / span;
    this.busyMsInWindow = 0;
    this.windowStart = now;
    return u;
  }
}
