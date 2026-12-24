/**
 * Cloudflare glue: one Durable Object class hosts every node (directory,
 * leader, copies); a node's role and region are encoded in its DO name.
 *
 * Locally all DOs live in one workerd process, so `DoNet` injects the
 * latency of the regions involved before and after each RPC. In production
 * set `latency: { scale: 0 }` and `config: { locationHints: true }` and let the network be real.
 */
import { DurableObject, waitUntil } from "cloudflare:workers";
import { coalescingClock, realClock } from "./core/clock.js";
import { ElasticClient } from "./core/client.js";
import type { Elastic, Methods } from "./core/elastic.js";
import { ElasticError } from "./core/errors.js";
import type { Shape } from "./core/fields.js";
import type { Secret } from "./core/envelope.js";
import { CHECKPOINT } from "./core/journal.js";
import { type ElasticNode, createNode } from "./core/host.js";
import { type Config, type DeepPartial, type Net, names, withConfig } from "./core/node.js";
import { LOCATION_HINTS, Latency, type LatencyOptions } from "./core/regions.js";
import { type Client, typedClient } from "./core/typed.js";

export interface RuntimeOptions {
  config?: DeepPartial<Config>;
  latency?: LatencyOptions;
  /**
   * Refuse messages that do not carry this. A Durable Object can only be
   * reached through a binding, so it is needed only if code you do not trust
   * holds the binding. Give the client the same value.
   */
  secret?: Secret;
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
      // The platform refused it before our code saw it: nothing ran.
      if ((e as any)?.overloaded === true) throw new ElasticError("overloaded", String(e));
      throw e;
    }
  }
}

/**
 * Returns the Durable Object class for `def`. Export it from your Worker and
 * bind it in wrangler config, e.g. `export const TicketSaleDO = elasticObject(TicketSale, "ELASTIC")`.
 */
export function elasticObject(
  def: Pick<Elastic, "core">,
  binding: string,
  options: (env: any) => RuntimeOptions = () => ({}),
) {
  return class ElasticObjectDO extends DurableObject<any> {
    private node: ElasticNode | null = null;
    private tickMs: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private ticking = false;
    private keepAlive = false;
    private armed = false;
    /** One coalescing timer per object for the virtual CPU and injected latency. */
    private clock = coalescingClock();

    // Methods other than `handle` are #private, not `private`: RPC can call
    // every method on the prototype, whatever TypeScript thinks of it.
    #build(name: string): ElasticNode {
      // An object cannot see its own name. Believing the caller would let the
      // first message after an eviction turn this node into another one.
      if (!this.env[binding]) throw new ElasticError("bad_argument", `the environment has no Durable Object binding ${JSON.stringify(binding)}: it is the second argument of elasticObject() and must be a binding's name in the wrangler config`);
      if (!this.env[binding].idFromName(name).equals(this.ctx.id)) throw new ElasticError("bad_argument", `this object is not ${name}`);
      const opts = options(this.env);
      const config = withConfig(opts.config);
      const latency = new Latency(opts.latency);
      return createNode(name, {
        storage: {
          get: (k) => this.ctx.storage.get(k),
          put: (k, v) => this.ctx.storage.put(k, v),
          write: (rows) => {
            // An alarm does not say which node it is for. Written with every
            // checkpoint (the first write is one), so that asking for an object
            // that does not exist stores nothing.
            if (CHECKPOINT in rows) rows = { ...rows, name };
            return writeAtomically(this.ctx.storage, rows);
          },
        },
        // Memory is ahead of the disk: restart this object from storage.
        fatal: (e) => this.ctx.abort(e.message),
        def: def.core,
        net: new DoNet(this.env[binding], latency, config.locationHints),
        clock: this.clock,
        rand: Math.random,
        latency,
        config,
        secret: opts.secret,
        setTick: (ms, keepAlive = true) => this.#setTick(ms, keepAlive),
      });
    }

    /**
     * Ticks run on in-memory timers: re-arming a DO alarm every 50 ms would be
     * a storage write each time. With `keepAlive`, a slow alarm keeps the
     * object resident and, if it was evicted or crashed, brings it back to
     * finish what it owes. With no tick there is neither timer nor alarm, and
     * the object can hibernate.
     */
    #setTick(ms: number | null, keepAlive: boolean) {
      this.tickMs = ms;
      this.keepAlive = ms !== null && keepAlive;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (ms !== null) this.#schedule();
      if (this.keepAlive === this.armed) return;
      this.armed = this.keepAlive;
      if (this.armed) void this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS);
      else void this.ctx.storage.deleteAlarm();
    }

    #schedule() {
      if (this.tickMs === null || this.timer) return;
      this.timer = setTimeout(async () => {
        this.timer = null;
        if (this.ticking) return this.#schedule();
        this.ticking = true;
        try {
          await this.node?.tick?.();
        } catch {
          /* a failed tick is retried next time */
        } finally {
          this.ticking = false;
          this.#schedule();
        }
      }, this.tickMs);
    }

    /**
     * The only RPC entry point. `name` tells a fresh DO which node it is;
     * `inMs` / `outMs` are the injected one-way latencies of this message.
     */
    async handle(name: string, method: string, args: unknown, inMs = 0, outMs = 0): Promise<unknown> {
      this.node ??= this.#build(name);
      await this.clock.sleep(inMs);
      const res = await this.node.handle(method, args);
      if (outMs <= 0) return res;
      const sent = structuredClone(res); // RPC copies on return: do not let the delay change what was sent
      await this.clock.sleep(outMs);
      return sent;
    }

    async alarm(): Promise<void> {
      this.armed = false; // this one is used up
      if (!this.node) {
        const name = await this.ctx.storage.get<string>("name");
        if (!name) return;
        this.node ??= this.#build(name);
      }
      try {
        await this.node.wake?.(); // recovery turns the ticks back on
      } catch {
        // E.g. rolled back to code that cannot read this state. The platform
        // gives up on a throwing alarm after a few tries, and nobody else may
        // ever call a copy that still holds acknowledged writes.
        await this.ctx.storage.setAlarm(Date.now() + 12 * KEEPALIVE_MS);
        return;
      }
      if (this.tickMs === null) return;
      this.#schedule();
      if (!this.keepAlive || this.armed) return;
      this.armed = true;
      await this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS);
    }
  };
}

const KEEPALIVE_MS = 5000;

/**
 * All of `rows` or none. Storage calls made without an `await` between them
 * commit as one transaction. `sync` resolves when that is confirmed on disk;
 * the platform's output gate would hold our replies until then anyway, but
 * waiting for it here is what lets later ops share the next commit.
 */
async function writeAtomically(storage: DurableObjectStorage, rows: Record<string, unknown>): Promise<void> {
  const puts = Object.entries(rows).filter(([, v]) => v !== undefined);
  const gone = Object.keys(rows).filter((k) => rows[k] === undefined);
  const done: Promise<unknown>[] = [];
  // At most 128 keys per call; allowConcurrency: other messages may arrive meanwhile.
  for (let i = 0; i < puts.length; i += 128) done.push(storage.put(Object.fromEntries(puts.slice(i, i + 128)), { allowConcurrency: true }));
  for (let i = 0; i < gone.length; i += 128) done.push(storage.delete(gone.slice(i, i + 128), { allowConcurrency: true }));
  await Promise.all(done);
  await storage.sync();
}

/**
 * The typed client for use inside a Worker. Keep one per isolate, so that what
 * it learns about where objects live is shared; it never shares I/O objects
 * between requests.
 *
 *   const sales = elasticClient(TicketSale, env.TICKETS);
 *   await sales.get("show-7", { region: "eu" }).buy({ userId: "ann" });
 */
export function elasticClient<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, ns: DurableObjectNamespace<any>, opts: RuntimeOptions = {}): Client<S, P, M> {
  return typedClient(def, elasticRouter(def, ns, opts));
}

/** The untyped router under it. Not exported from the package. */
export function elasticRouter(def: Pick<Elastic, "core">, ns: DurableObjectNamespace<any>, opts: RuntimeOptions = {}): ElasticClient {
  if (typeof ns?.idFromName !== "function") throw new Error(`elasticClient(${def.core.name}): the second argument must be a Durable Object binding, e.g. env.TICKETS; is it in the wrangler config?`);
  const config = withConfig(opts.config);
  const latency = new Latency(opts.latency);
  const net = new DoNet(ns, latency, config.locationHints, false);
  return new ElasticClient({ def: def.core, net, clock: realClock, rand: Math.random, latency, config, secret: opts.secret, background: (p) => waitUntil(p) });
}
