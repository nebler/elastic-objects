/**
 * Cloudflare glue: one Durable Object class hosts every node (directory,
 * leader, copies); a node's role and region are encoded in its DO name.
 *
 * Locally all DOs live in one workerd process, so `DoNet` injects the
 * latency of the regions involved before and after each RPC. In production
 * set `latencyScale: 0` and `locationHints: true` and let the network be real.
 */
import { DurableObject } from "cloudflare:workers";
import { coalescingClock, realClock } from "./core/clock.js";
import { ElasticClient } from "./core/client.js";
import type { ElasticDef } from "./core/define.js";
import { type ElasticNode, createNode } from "./core/host.js";
import { type Config, type DeepPartial, type Net, names, withConfig } from "./core/node.js";
import { LOCATION_HINTS, Latency, type LatencyOptions } from "./core/regions.js";

export interface RuntimeOptions {
  config?: DeepPartial<Config>;
  latency?: LatencyOptions;
}

/** RPC to a node's DO, with injected regional latency. */
export class DoNet implements Net {
  private stubs = new Map<string, any>();

  constructor(
    private ns: any,
    private latency: Latency,
    private locationHints: boolean,
    /** Stubs are I/O objects: a Worker must not reuse them across requests, a DO may. */
    private cacheStubs = true,
  ) {}

  private stub(name: string) {
    let s = this.cacheStubs ? this.stubs.get(name) : undefined;
    if (!s) {
      const hint = this.locationHints ? LOCATION_HINTS[names.regionOf(name)] : undefined;
      s = this.ns.get(this.ns.idFromName(name), hint ? { locationHint: hint as DurableObjectLocationHint } : undefined);
      if (this.cacheStubs) this.stubs.set(name, s);
    }
    return s;
  }

  /**
   * Both legs of the injected latency are slept by the *callee*, on its
   * coalescing clock: same total delay, far fewer platform timers.
   */
  async call<T>(from: string, to: string, method: string, args?: unknown): Promise<T> {
    const there = names.regionOf(to);
    const inMs = this.latency.oneWayMs(from, there);
    const outMs = this.latency.oneWayMs(there, from);
    try {
      return (await (this.stub(to) as any).handle(to, method, args ?? null, inMs, outMs)) as T;
    } catch (e) {
      this.stubs.delete(to); // a broken stub must be replaced
      throw e;
    }
  }
}

/**
 * Returns the Durable Object class for `def`. Export it from your Worker and
 * bind it in wrangler config, e.g. `export const TicketSaleDO = elasticObject(TicketSale, "ELASTIC")`.
 */
export function elasticObject(
  def: ElasticDef,
  binding: string,
  options: (env: any) => RuntimeOptions = () => ({}),
) {
  return class ElasticObjectDO extends DurableObject<any> {
    private node: ElasticNode | null = null;
    private tickMs: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private ticking = false;
    /** One coalescing timer per object for the virtual CPU and injected latency. */
    private clock = coalescingClock();

    private build(name: string): ElasticNode {
      const opts = options(this.env);
      const config = withConfig(opts.config);
      const latency = new Latency(opts.latency);
      return createNode(name, {
        storage: { get: (k) => this.ctx.storage.get(k), put: (k, v) => this.ctx.storage.put(k, v) },
        def,
        net: new DoNet(this.env[binding], latency, config.locationHints),
        clock: this.clock,
        rand: Math.random,
        latency,
        config,
        setTick: (ms) => this.setTick(ms),
      });
    }

    /**
     * Ticks run on in-memory timers: re-arming a DO alarm every 50 ms would be
     * a storage write each time. A slow alarm only keeps the object resident
     * and restarts the timer if it was dropped.
     */
    private setTick(ms: number | null) {
      this.tickMs = ms;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (ms === null) {
        void this.ctx.storage.deleteAlarm();
        return;
      }
      this.schedule();
      void this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS);
    }

    private schedule() {
      if (this.tickMs === null || this.timer) return;
      this.timer = setTimeout(async () => {
        this.timer = null;
        if (this.ticking) return this.schedule();
        this.ticking = true;
        try {
          await this.node?.tick?.();
        } catch {
          /* a failed tick is retried next time */
        } finally {
          this.ticking = false;
          this.schedule();
        }
      }, this.tickMs);
    }

    /**
     * The only RPC entry point. `name` tells a fresh DO which node it is;
     * `inMs` / `outMs` are the injected one-way latencies of this message.
     */
    async handle(name: string, method: string, args: unknown, inMs = 0, outMs = 0): Promise<unknown> {
      this.node ??= this.build(name);
      await this.clock.sleep(inMs);
      const res = await this.node.handle(method, args);
      await this.clock.sleep(outMs);
      return res;
    }

    async alarm(): Promise<void> {
      // Node state is in memory; an evicted node just stops (see README, known gaps).
      if (!this.node || this.tickMs === null) return;
      this.schedule();
      await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS);
    }
  };
}

const KEEPALIVE_MS = 5000;

/**
 * A router for use inside a Worker. Keep one per isolate so the topology
 * cache is shared; it never shares I/O objects between requests.
 */
export function elasticClient(def: ElasticDef, ns: DurableObjectNamespace<any>, opts: RuntimeOptions = {}) {
  const config = withConfig(opts.config);
  const latency = new Latency(opts.latency);
  return new ElasticClient({ def, net: new DoNet(ns, latency, config.locationHints, false), clock: realClock, rand: Math.random, latency, config });
}
