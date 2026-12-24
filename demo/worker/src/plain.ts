/**
 * The baseline: one ordinary Durable Object in the home region holding the
 * whole sale. Every request from every region goes here and pays the RTT.
 * It has the same virtual CPU per op as the elastic copies, so it saturates
 * near 1000 / CPU_MS_PER_OP ops/s and then sheds with "overloaded".
 */
import { DurableObject } from "cloudflare:workers";
import { VirtualCpu, coalescingClock } from "@elastic-objects/runtime/core";
import { blood } from "./blood.js";
import { type Env, settings } from "./config.js";

export class PlainTicketDO extends DurableObject<Env> {
  private total = 0;
  private sold: [ticket: number, user: string][] = [];
  private joined = 0;
  private cpu: VirtualCpu;
  private cost: number;
  /** One coalescing timer for the virtual CPU and the injected client latency. */
  private clock = coalescingClock();

  /** Wrap an op in the client→home and home→client latency (slept here, not in the Worker). */
  private async leg<T>(oneWayMs: number, f: () => Promise<T>): Promise<T> {
    await this.clock.sleep(oneWayMs);
    const r = await f();
    await this.clock.sleep(oneWayMs);
    return r;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const s = settings(env);
    this.cpu = new VirtualCpu(this.clock, s.maxQueueMs);
    this.cost = s.cpuMs;
  }

  reset(tickets: number) {
    this.total = tickets;
    this.sold = [];
    this.joined = 0;
    return { ok: true };
  }

  buy(userId: string, oneWayMs = 0) {
    return this.leg(oneWayMs, () => this.buyNow(userId));
  }

  private async buyNow(userId: string) {
    const r = await this.cpu.run(this.cost, () => {
      // The decision itself is the Blood kernel's (wasm).
      if (!blood.canSpend(this.total - this.sold.length, 1)) return { ok: false as const, reason: "sold_out" as const };
      const ticketId = this.sold.length;
      this.sold.push([ticketId, userId]);
      return { ok: true as const, ticketId };
    });
    return r ? r.value : { ok: false as const, reason: "overloaded" as const };
  }

  join(oneWayMs = 0) {
    return this.leg(oneWayMs, () => this.joinNow());
  }

  private async joinNow() {
    const r = await this.cpu.run(this.cost, () => ++this.joined);
    return r ? { ok: true as const } : { ok: false as const, reason: "overloaded" as const };
  }

  stock(oneWayMs = 0) {
    return this.leg(oneWayMs, () => this.stockNow());
  }

  private async stockNow() {
    const r = await this.cpu.run(this.cost, () => blood.stock(this.total, this.sold.length));
    return r ? { ok: true as const, remaining: r.value, stalenessMs: 0 } : { ok: false as const, reason: "overloaded" as const };
  }

  /** Same virtual CPU and latency as every other op; the elastic side's `addTickets` is an exclusive op. */
  addTickets(n: number, oneWayMs = 0) {
    return this.leg(oneWayMs, async () => {
      const r = await this.cpu.run(this.cost, () => (this.total += n));
      return r ? { ok: true as const, total: r.value } : { ok: false as const, reason: "overloaded" as const };
    });
  }

  stats() {
    return { total: this.total, sold: this.sold.length, remaining: this.total - this.sold.length, joined: this.joined, queueMs: this.cpu.queueMs() };
  }

  audit() {
    const seen = new Set<number>();
    const buyers = new Set<string>();
    let dup = 0;
    for (const [t, u] of this.sold) {
      if (seen.has(t)) dup++;
      seen.add(t);
      buyers.add(u);
    }
    const oversold = Math.max(0, this.sold.length - this.total);
    return { sold: this.sold.length, uniqueBuyers: buyers.size, duplicateTickets: dup, oversold, ok: dup === 0 && oversold === 0 };
  }
}
