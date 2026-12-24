/**
 * The router. It runs in the stateless Worker in front of the object.
 *
 *  - exclusive ops go to the leader;
 *  - read / merge / escrow ops go to a copy in the caller's region, or to the
 *    nearest region that has one (or the leader, if that is nearer);
 *  - the topology comes from the directory and is cached for `topologyTtlMs`.
 *
 * It also keeps a sliding window of outcomes and latencies for stats.
 */
import type { Clock, Rand } from "./clock.js";
import type { ElasticDef, OpClass } from "./define.js";
import type { Audit } from "./leader.js";
import { Window } from "./events.js";
import { type Config, type Net, type Outcome, type Topology, names } from "./node.js";
import type { Latency, Region } from "./regions.js";

export interface ClientDeps {
  def: ElasticDef;
  net: Net;
  clock: Clock;
  rand: Rand;
  latency: Latency;
  config: Config;
}

export class ElasticClient {
  private topo: Topology | null = null;
  private fetchedAt = -Infinity;
  readonly window = new Window();

  constructor(private deps: ClientDeps) {}

  private get dir() {
    return names.directory(this.deps.def.name, this.deps.config.home);
  }

  /**
   * Cached topology, refreshed by whichever request finds it stale. (In-flight
   * fetches are not shared: in a Worker, I/O belongs to one request.)
   */
  async topology(force = false): Promise<Topology | null> {
    const fresh = this.deps.clock.now() - this.fetchedAt < this.deps.config.topologyTtlMs;
    if (this.topo && fresh && !force) return this.topo;
    this.fetchedAt = this.deps.clock.now(); // others keep using the old copy meanwhile
    let t: Topology | null;
    try {
      t = await this.deps.net.call<Topology | null>(this.deps.config.home, this.dir, "topology");
    } catch (e) {
      // The directory is not on the data path: route by the last known topology.
      if (this.topo && !force) return this.topo;
      throw e;
    }
    if (!this.topo || !t || t.epoch > this.topo.epoch || (t.epoch === this.topo.epoch && t.version >= this.topo.version) || force) this.topo = t;
    this.fetchedAt = this.deps.clock.now();
    return this.topo;
  }

  /** Start a new sale / object generation. */
  async reset(params: unknown): Promise<void> {
    await this.deps.net.call(this.deps.config.home, this.dir, "reset", params);
    await this.refresh();
  }

  /** Pick where a non-exclusive op from `origin` should run. */
  route(origin: Region, t: Topology, avoid?: string): string {
    const here = t.copies.filter((c) => c.region === origin && c.name !== avoid);
    if (here.length) return here[Math.floor(this.deps.rand() * here.length)]!.name;
    const regions = new Set(t.copies.filter((c) => c.name !== avoid).map((c) => c.region));
    regions.add(t.leader.region);
    const best = this.deps.latency.nearest(origin, regions)!;
    const there = t.copies.filter((c) => c.region === best && c.name !== avoid);
    if (best === t.leader.region && there.length === 0) return t.leader.name;
    return there.length ? there[Math.floor(this.deps.rand() * there.length)]!.name : t.leader.name;
  }

  /** Call one method on the object from a client in `origin`. */
  async call(origin: Region, op: string, args: unknown): Promise<Outcome> {
    const cls = this.deps.def.classOf(op);
    const t0 = this.deps.clock.now();
    const out = cls ? await this.dispatch(origin, op, args, cls) : ({ ok: false, reason: "error", detail: `unknown op ${op}` } as Outcome);
    this.window.record(this.deps.clock.now(), cls ?? "error", this.deps.clock.now() - t0, out.ok);
    return out;
  }

  private async dispatch(origin: Region, op: string, args: unknown, cls: OpClass): Promise<Outcome> {
    let t = await this.topology().catch(() => null);
    if (!t || !t.leader.name) return { ok: false, reason: "error", detail: "object not initialised, or its directory is unreachable" };
    const req = { op, args, origin };
    let target = cls === "exclusive" ? t.leader.name : this.route(origin, t);
    for (let attempt = 0; ; attempt++) {
      let out: Outcome;
      let ambiguous = false;
      try {
        out = await this.deps.net.call<Outcome>(origin, target, "op", req);
      } catch (e) {
        // A thrown RPC may have run on the far side (only the reply was
        // lost). Re-running is safe for reads only: a retried buy, join or
        // exclusive op could take effect twice.
        out = { ok: false, reason: "error", detail: String(e) };
        ambiguous = true;
      }
      if (out.ok || attempt >= 1) return out;
      if (ambiguous && cls !== "read") {
        await this.topology(true).catch(() => null); // the next call should not hit the same dead route
        return out;
      }
      if (out.reason === "retired" || out.reason === "error") {
        t = (await this.topology(true).catch(() => null)) ?? t; // stale route: refresh and retry once
        target = cls === "exclusive" ? t.leader.name : this.route(origin, t);
      } else if (out.reason === "overloaded" && cls !== "exclusive") {
        target = this.route(origin, t, target); // try one other copy
      } else return out;
    }
  }

  /**
   * Run steps in order. If at least two of them must go to the leader, ship
   * the whole list there (one round trip); otherwise call them one by one.
   * The simulation found shipping only pays off with ≥2 dependent remote steps.
   */
  async sequence(origin: Region, steps: { op: string; args: unknown }[]): Promise<Outcome[]> {
    const remote = steps.filter((s) => this.deps.def.classOf(s.op) === "exclusive").length;
    if (remote >= 2) {
      const t = await this.topology();
      if (t?.leader.name) return this.deps.net.call(origin, t.leader.name, "sequence", { steps, origin });
    }
    const out: Outcome[] = [];
    for (const s of steps) out.push(await this.call(origin, s.op, s.args));
    return out;
  }

  /** Leader-side stats plus this router's view of rates and latency. */
  async stats() {
    const t = await this.topology();
    const leader = t?.leader.name ? await this.deps.net.call(this.deps.config.home, t.leader.name, "stats") : null;
    return { leader, client: this.window.summary(this.deps.clock.now()) };
  }

  /**
   * A consistent snapshot of the state and of where every escrow token is, for
   * invariant checks. Ops at the leader pause while it is taken. Check
   * `consistent`: if a copy was unreachable, the numbers are a lower bound.
   */
  async audit(): Promise<Audit | null> {
    const t = await this.topology(true);
    if (!t?.leader.name) return null;
    return this.deps.net.call(this.deps.config.home, t.leader.name, "audit");
  }

  /** Ask the leader to hand off to `region` now (tests and demos). */
  async moveLeader(region: Region): Promise<void> {
    const t = await this.topology(true);
    if (t?.leader.name) await this.deps.net.call(this.deps.config.home, t.leader.name, "moveTo", { region });
    await this.refresh();
  }

  /** Fetch the topology now, or on the next call if that fails. */
  private async refresh(): Promise<void> {
    await this.topology(true).catch(() => (this.fetchedAt = -Infinity));
  }
}
