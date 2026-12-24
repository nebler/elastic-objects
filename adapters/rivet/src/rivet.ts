/**
 * Rivet glue: hosts the elastic core (`runtime/src/core`, unmodified) on Rivet
 * Actors. The counterpart of `runtime/src/do.ts`.
 *
 *   elastic node name "TicketSale/3/copy/eu/2"
 *     = actor `elastic`, key ["TicketSale","3","copy","eu","2"], pool "region-eu"
 *
 * A region is a node *pool*: `getOrCreate` names the pool, so the actor is
 * placed on a process that serves that region. (With several Rivet datacenters
 * you would pass `createInRegion` as well; see `placement`.)
 */
import { actor } from "rivetkit";
import { db } from "rivetkit/db";
import {
  type Config,
  type DeepPartial,
  type Client,
  type Elastic,
  ElasticError,
  type ElasticNode,
  ElasticClient,
  Latency,
  type LatencyOptions,
  type Methods,
  type Net,
  type Region,
  type Secret,
  type Shape,
  coalescingClock,
  createNode,
  names,
  realClock,
  typedClient,
  withConfig,
} from "@elastic-objects/runtime/core";

export interface Placement {
  poolName?: string;
  createInRegion?: string;
}

export interface RivetOptions {
  /**
   * Shared by the nodes and by the backend's router. Required: any client that
   * reaches the gateway can call an actor's actions, so without it anybody
   * could send a node `retire` or `borrow`. Keep it on the server.
   */
  secret: Secret;
  config?: DeepPartial<Config>;
  latency?: LatencyOptions;
  /** Where an actor of this region should run. Default: pool `region-<region>`. */
  placement?: (region: Region) => Placement;
}

export const defaultPlacement = (region: Region): Placement => ({ poolName: `region-${region}` });

/** Name of the one actor type that hosts every node of an elastic object. */
export const ACTOR = "elastic";

type AnyClient = Record<string, any>;

/** RPC to a node's actor. As in DoNet, the callee sleeps both latency legs. */
export class RivetNet implements Net {
  private handles = new Map<string, any>();

  constructor(
    private client: () => AnyClient,
    private latency: Latency,
    private placement: (region: Region) => Placement = defaultPlacement,
  ) {}

  private handle(name: string) {
    let h = this.handles.get(name);
    if (!h) {
      h = this.client()[ACTOR].getOrCreate(name.split("/"), this.placement(names.regionOf(name)));
      this.handles.set(name, h);
    }
    return h;
  }

  async call<T>(from: string, to: string, method: string, args?: unknown): Promise<T> {
    const there = names.regionOf(to);
    const r = await this.handle(to).handle(method, args ?? null, this.latency.oneWayMs(from, there), this.latency.oneWayMs(there, from));
    if (r.refused) throw ElasticError.from(r.refused)!;
    return r.value;
  }
}

/** Rivet's shortest recurring job. */
const KEEPALIVE_MS = 5000;

/**
 * Drives `tick()` for one actor. The DO host uses one alarm for two jobs that
 * Rivet separates:
 *  - staying awake: timers do not count as activity, so a `keepAwake` promise
 *    is held while the node wants ticks;
 *  - coming back after a crash: a durable cron job, because otherwise nothing
 *    restarts the actor until somebody calls it.
 */
class Ticker {
  private ms: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ticking = false;
  private release: (() => void) | null = null;

  constructor(
    private tick: () => Promise<void> | undefined,
    private keepAwake: (p: Promise<void>) => void,
    private setCron: (on: boolean) => void,
  ) {}

  set(ms: number | null) {
    this.ms = ms;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (ms === null) {
      if (this.release) this.setCron(false);
      this.stop();
      return;
    }
    if (!this.release) {
      this.keepAwake(new Promise((r) => (this.release = r)));
      this.setCron(true);
    }
    this.schedule();
  }

  /** The actor is going to sleep: stop ticking, but keep the cron job that wakes it. */
  stop() {
    this.ms = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.release?.();
    this.release = null;
  }

  private schedule() {
    if (this.ms === null || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.ticking) return;
      this.ticking = true;
      try {
        await this.tick();
      } catch {
        /* a failed tick is retried next time */
      } finally {
        this.ticking = false;
        this.schedule();
      }
    }, this.ms);
  }
}

const PUT = "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v";

/** The actor definition for `def`. Register it as `{ use: { [ACTOR]: elasticActor(def) } }`. */
export function elasticActor(defs: Pick<Elastic, "core"> | Pick<Elastic, "core">[], opts: RivetOptions) {
  if (![opts?.secret].flat().some(Boolean)) throw new Error("elasticActor needs a secret: Rivet actors can be called from outside");
  const byName = new Map([defs].flat().map(({ core }) => [core.name, core]));
  const latency = new Latency(opts.latency);
  const config = withConfig(opts.config);

  return actor({
    db: db({
      onMigrate: async (d) => {
        await d.execute("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
      },
    }),

    createVars: (c: any): { node: ElasticNode; ticker: Ticker; clock: ReturnType<typeof coalescingClock> } => {
      const name = c.key.join("/");
      const def = byName.get(names.parse(name).cls);
      if (!def) throw new Error(`no elastic object registered for ${name}`);
      const clock = coalescingClock();
      let node: ElasticNode;
      const ticker = new Ticker(
        () => node.tick?.(),
        (p) => void c.keepAwake(p),
        (on) => {
          const job = on ? c.cron.every({ name: "keepalive", interval: KEEPALIVE_MS, action: "keepAlive", maxHistory: 0 }) : c.cron.delete("keepalive");
          job.catch((error: unknown) => c.log.warn({ msg: "keepalive job", error: String(error) }));
        },
      );
      node = createNode(name, {
        def,
        clock,
        latency,
        config,
        secret: opts.secret,
        rand: Math.random,
        net: new RivetNet(() => c.client(), latency, opts.placement),
        setTick: (ms) => ticker.set(ms),
        storage: {
          get: async (k) => {
            const [row] = await c.db.execute("SELECT v FROM kv WHERE k = ?", k);
            return row ? JSON.parse(row.v) : undefined;
          },
          put: async (k, v) => void (await c.db.execute(PUT, k, JSON.stringify(v))),
          // There is no output gate to lean on: the promise resolves once the
          // transaction is committed, and the core's own gate waits for it.
          write: (rows) =>
            c.db.transaction(
              async (tx: any) => {
                for (const [k, v] of Object.entries(rows)) {
                  if (v === undefined) await tx.execute("DELETE FROM kv WHERE k = ?", k);
                  else await tx.execute(PUT, k, JSON.stringify(v));
                }
              },
              { name: "journal" },
            ),
        },
        // Rivet has no `ctx.abort()`. Sleeping also drops `vars`, and the next
        // message rebuilds the node from storage.
        fatal: () => c.sleep(),
      });
      return { node, ticker, clock };
    },

    onSleep: (c: any) => c.vars.ticker.stop(),

    actions: {
      handle: async (c: any, method: string, args: unknown, inMs = 0, outMs = 0): Promise<any> => {
        await c.vars.clock.sleep(inMs);
        let res: { value?: unknown; refused?: string };
        try {
          res = { value: await c.vars.node.handle(method, args) };
        } catch (e) {
          // Rivet hides error messages from callers, and with them whether the message had any effect.
          const known = ElasticError.from(e);
          if (!known) throw e;
          res = { refused: known.message };
        }
        if (outMs <= 0) return res;
        const sent = structuredClone(res); // later ops must not change what was sent
        await c.vars.clock.sleep(outMs);
        return sent;
      },
      /** The cron job: after a crash this is what recovers the node and restarts its ticks. */
      keepAlive: (c: any) => c.vars.node.wake?.(),
      /** Which OS process hosts this actor (tests use it to prove placement). */
      whereami: () => ({ pid: process.pid }),
    },
  });
}

/** The typed client for a backend process: `client` is a RivetKit client for the registry. */
export function elasticClient<S extends Shape, P, M extends Methods>(def: Elastic<S, P, M>, client: AnyClient, opts: RivetOptions): Client<S, P, M> {
  return typedClient(def, elasticRouter(def, client, opts));
}

/** The untyped router under it. */
export function elasticRouter(def: Pick<Elastic, "core">, client: AnyClient, opts: RivetOptions): ElasticClient {
  const latency = new Latency(opts.latency);
  return new ElasticClient({
    def: def.core,
    net: new RivetNet(() => client, latency, opts.placement),
    clock: realClock,
    rand: Math.random,
    latency,
    config: withConfig(opts.config),
    secret: opts.secret,
  });
}
