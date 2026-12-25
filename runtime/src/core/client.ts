/**
 * The router. It runs in the stateless Worker in front of the object.
 *
 *  - exclusive ops go to the leader;
 *  - read and merge ops go to a copy in the caller's region, or to the
 *    nearest region that has one (or the leader, if that is nearer);
 *  - a call with an idempotency key that may have been sent before goes to the
 *    leader, the only node that can find out whether it ran.
 *
 * The topology comes from the directory once. After that, nodes attach a newer
 * one to the answers of ops, and an old one is refreshed in the background, so
 * no op waits for the directory unless its route turned out to be wrong.
 *
 * After an ambiguous failure the router repeats only what cannot do harm: a
 * read, or a call with an idempotency key. Anything else is the caller's call.
 *
 * `call` never throws: a failure says whether the op ran. The lifecycle and
 * admin calls throw an `ElasticError`, which says the same.
 */
import { type Clock, type Rand, within } from "./clock.js";
import type { ElasticDef, OpClass } from "./define.js";
import { PROTOCOL, type Secret, seal, tokenOf } from "./envelope.js";
import { ElasticError, type Failure, failure, failureOf } from "./errors.js";
import { validKey } from "./keys.js";
import type { Audit } from "./leader.js";
import { Window } from "./events.js";
import { type Config, type Net, type OpRequest, type Outcome, type Reply, type Topology, names, newer } from "./node.js";
import type { Latency, Region } from "./regions.js";

export interface ClientDeps {
  def: ElasticDef;
  net: Net;
  clock: Clock;
  rand: Rand;
  latency: Latency;
  config: Config;
  /** Which object of the definition. Default: its one unnamed object. */
  id?: string;
  /** The same secret as the object's nodes, if the host uses one. */
  secret?: Secret;
  /** Keep a promise running after the caller is done (`waitUntil` in a Worker). */
  background?(p: Promise<unknown>): void;
}

export interface CallOptions {
  /**
   * Idempotency key, 1 to 200 characters, unique per logical call. Calls with
   * the same key run at most once and get the same answer, whichever copy or
   * leader they reach, for as long as the key is remembered (`config.keys`).
   * After a lost answer the router repeats such a call by itself.
   */
  key?: string;
  /**
   * This key has never been sent before. The nearest copy may then run the op,
   * as without a key. Leave it out for a retry, or if you are not sure: the
   * leader runs the op, after a round trip to every copy (exclusive ops: at once).
   */
  first?: boolean;
  /** Give up after this long (default `config.opTimeoutMs`). The op may still run. */
  timeoutMs?: number;
}

/** Attempts at one call with an idempotency key, while its outcome is unknown. */
const KEYED_ATTEMPTS = 5;
/** Routers kept by `get()`. */
const MAX_OBJECTS = 1000;

export class ElasticClient {
  readonly id: string;
  private readonly obj: string;
  private topo: Topology | null = null;
  private fetchedAt = -Infinity;
  /** Nodes that failed to answer, and until when to avoid them. */
  private suspects = new Map<string, number>();
  private family: Map<string, ElasticClient>;
  readonly window = new Window();

  constructor(private deps: ClientDeps) {
    this.id = deps.id ?? "";
    this.obj = names.object(deps.def.name, this.id);
    this.family = new Map([[this.id, this]]);
  }

  /** The router for another object of the same definition. Nothing is sent. */
  get(id: string): ElasticClient {
    let c = this.family.get(id);
    if (!c) {
      c = new ElasticClient({ ...this.deps, id });
      c.family = this.family;
      if (this.family.size >= MAX_OBJECTS) this.family.delete(this.family.keys().next().value!);
      this.family.set(id, c);
    }
    return c;
  }

  private get dir() {
    return names.directory(this.obj, this.deps.config.home);
  }

  private async send<T>(from: Region, to: string, method: string, args: unknown, ms: number): Promise<T> {
    const a = tokenOf(this.deps.secret);
    const body = seal(args, { p: PROTOCOL, ...(a === undefined ? {} : { a }) });
    return within(this.deps.clock, ms, this.deps.net.call<T>(from, to, method, body), `${method} → ${to}`);
  }

  // ---- topology --------------------------------------------------------------

  /**
   * The newest topology this router knows, or null if there is no object.
   * `force` asks the directory now and returns its answer.
   */
  async topology(force = false, from: Region = this.deps.config.home, ms?: number): Promise<Topology | null> {
    if (!force && this.topo?.leader.name) {
      if (this.deps.clock.now() - this.fetchedAt >= this.deps.config.topologyTtlMs) this.refreshSoon(from);
      return this.topo;
    }
    return this.fetchTopology(from, ms);
  }

  private async fetchTopology(from: Region, ms = this.deps.config.rpcTimeoutMs): Promise<Topology | null> {
    this.fetchedAt = this.deps.clock.now();
    const t = await this.send<Topology | null>(from, this.dir, "topology", null, Math.min(ms, this.deps.config.rpcTimeoutMs));
    if (!t) this.topo = null;
    else this.adopt(t);
    return t;
  }

  private adopt(t: Topology) {
    if (newer(t, this.topo)) this.topo = t;
  }

  /** Nobody waits for this one. (In a Worker, I/O belongs to one request, so fetches are not shared.) */
  private refreshSoon(from: Region) {
    const p = this.fetchTopology(from).catch(() => {});
    this.deps.background?.(p);
  }

  private suspect(name: string) {
    this.suspects.set(name, this.deps.clock.now() + this.deps.config.suspectMs);
  }

  /** Pick where a non-exclusive op from `origin` should run. */
  route(origin: Region, t: Topology, avoid?: string): string {
    const now = this.deps.clock.now();
    for (const [n, until] of this.suspects) if (until <= now) this.suspects.delete(n);
    const all = [...t.copies, t.leader].filter((n) => n.name !== avoid);
    const good = all.filter((n) => !this.suspects.has(n.name));
    const from = good.length ? good : all.length ? all : [t.leader];
    const region = from.some((n) => n.region === origin) ? origin : this.deps.latency.nearest(origin, new Set(from.map((n) => n.region)))!;
    const there = from.filter((n) => n.region === region);
    // The leader has other work: use it only where there is no copy.
    const copies = there.filter((n) => n.name !== t.leader.name);
    return copies.length ? copies[Math.floor(this.deps.rand() * copies.length)]!.name : there[0]!.name;
  }

  // ---- calls -----------------------------------------------------------------

  /** Call one method on the object from a client in `origin`. Never throws. */
  async call(origin: Region, op: string, args: unknown, opts: CallOptions = {}): Promise<Outcome> {
    const cls = this.deps.def.classOf(op);
    const t0 = this.deps.clock.now();
    let out: Outcome;
    if (!cls) out = failure("unknown_op", "no", `unknown op ${op}`);
    else if (!this.deps.latency.regions.includes(origin)) out = failure("bad_argument", "no", `unknown region ${origin}`);
    else if (opts.key !== undefined && !validKey(opts.key)) out = failure("bad_argument", "no", "a key is a string of 1 to 200 characters");
    else out = await this.dispatch(origin, op, args, cls, opts);
    this.window.record(this.deps.clock.now(), cls ?? "error", this.deps.clock.now() - t0, out.ok, op);
    return out;
  }

  private async dispatch(origin: Region, op: string, args: unknown, cls: OpClass, opts: CallOptions): Promise<Outcome> {
    const { clock, config } = this.deps;
    const until = clock.now() + (opts.timeoutMs ?? config.opTimeoutMs);
    // Keys are kept long enough for repeats within this time, and no longer for sure.
    const repeatUntil = Math.min(until, clock.now() + config.opTimeoutMs);
    let t: Topology | null;
    try {
      t = await this.topology(false, origin, until - clock.now());
    } catch (e) {
      // This call has not run. But if its key may have been sent before, nobody has looked.
      const ran = opts.key !== undefined && !opts.first && cls !== "read" ? "unknown" : "no";
      if (clock.now() >= until) return failure("timeout", ran, "the time was over before the object's directory answered", true);
      return failure("unreachable", ran, `the object's directory is unreachable: ${e}`, true);
    }
    if (!t || t.destroyed) return failure("not_found", "no", t ? "the object was destroyed" : "there is no object with this id: call create() first");
    if (!t.leader.name) return failure("unreachable", "no", "the object is being created");

    const read = cls === "read";
    /** The object this call is for. Another one may be made under the same id while we repeat it. */
    let life = t.epoch;
    // A read with a key is just a read.
    const req: OpRequest = { op, args, origin, tv: [t.epoch, t.version], ...(read && { read }), ...(read || opts.key === undefined ? {} : { key: opts.key, first: opts.first === true }) };
    const pick = (avoid?: string) => (cls === "exclusive" || (req.key !== undefined && !req.first) ? t!.leader.name : this.route(origin, t!, avoid));
    let target = pick();
    /** Some attempt may have run, so a later "no" is only about the later one. */
    let doubt = false;
    const verdict = (f: Failure): Failure => (doubt && f.ran === "no" ? { ...f, ran: "unknown", retryable: true } : f);
    /** The caller may have sent this key before, in another call. Then "no" counts only from the leader, once it has looked. */
    const repeat = req.key !== undefined && !req.first;
    for (let attempt = 1; ; attempt++) {
      let out: Reply;
      let silent = false;
      const left = Math.max(0, until - clock.now());
      try {
        // A node that hangs must leave a keyed call time to ask again.
        const share = Math.max(0, repeatUntil - clock.now());
        out = await this.send<Reply>(origin, target, "op", req, req.key !== undefined && attempt < KEYED_ATTEMPTS && share > 0 ? Math.max(share / 2, Math.min(share, 500)) : left);
      } catch (e) {
        // A thrown RPC may have run on the far side (only the reply was lost).
        out = failureOf(e);
        silent = out.ran === "unknown";
      }
      if (out.topo) this.adopt(out.topo);
      const { topo: _, sure, ...rest } = out;
      out = rest as Outcome;
      // ("retired" is dealt with below: this route is stale, and the call goes on to a node that can look.)
      const unsure = !out.ok && repeat && !sure && out.ran === "no";
      if (unsure && !out.ok && out.code !== "retired") out = { ...out, ran: "unknown", retryable: true };
      if (silent) {
        this.suspect(target);
        if (read || req.key === undefined) this.refreshSoon(origin); // the next call should not hit the same dead route
        out = { ...(out as Failure), retryable: read || req.key !== undefined };
      }
      if (out.ok) return out;
      if (!read && req.key !== undefined && (doubt || out.ran === "unknown")) {
        // It may have run. The key makes another attempt safe: the leader finds
        // the first one's answer, or makes sure that it never runs.
        doubt = true;
        const again = attempt < KEYED_ATTEMPTS && clock.now() < repeatUntil && (out.ran === "unknown" || out.retryable);
        if (!again) return verdict(out);
        const wait = Math.min(1000, config.gossipMs * 2 ** attempt) * (0.5 + this.deps.rand());
        await clock.sleep(Math.min(wait, Math.max(0, repeatUntil - clock.now())));
        const asked = await this.fetchTopology(origin, Math.max(1, until - clock.now())).catch(() => null);
        if (asked?.destroyed) return verdict(failure("not_found", "no", "the object was destroyed"));
        if (clock.now() >= repeatUntil) return verdict(out); // the lookup took too long: a repeat now might outlive the key
        t = this.topo?.leader.name ? this.topo : t;
        // The object that may have run it is gone, and its keys with it: here it would run a second time.
        if (t.epoch !== life) return failure("not_found", "unknown", "the object was destroyed, and another one made");
        req.first = undefined;
        target = pick();
        continue;
      }
      if (attempt >= (read ? 3 : 2) || clock.now() >= until) return unsure ? { ...out, ran: "unknown", retryable: true } : out;
      const last = target;
      if (silent) {
        if (!read) return out;
        if (this.topo?.destroyed) return failure("not_found", "no", "the object was destroyed");
        if (this.topo?.leader.name) t = this.topo; // else it is being made again, and has no nodes yet
        target = pick(last);
      } else if (out.code === "retired") {
        // Stale route. The op did not run, but it is no longer the first attempt: another copy may be asked next.
        const asked = await this.topology(true, origin, Math.max(1, until - clock.now())).catch(() => null);
        if (asked?.destroyed) return failure("not_found", repeat ? "unknown" : "no", "the object was destroyed");
        t = this.topo?.leader.name ? this.topo : t;
        life = t.epoch;
        req.first = undefined;
        target = pick();
      } else if (out.ran === "no" && out.retryable && cls !== "exclusive" && req.key === undefined) {
        // The leader has already asked everybody: a copy knows no better, and if
        // it does not answer, a clear "did not run" would become "unknown".
        if (out.here || (out.code === "unreachable" && last === t.leader.name)) return out;
        target = pick(last); // try one other copy
        if (target === last) return out;
      } else return out;
    }
  }

  /**
   * Run steps in order. If at least two of them must go to the leader, ship
   * the whole list there (one round trip); otherwise call them one by one.
   * The simulation found shipping only pays off with ≥2 dependent remote steps.
   * This is not a transaction: a step that fails does not stop the next one.
   */
  async sequence(origin: Region, steps: { op: string; args: unknown; key?: string }[]): Promise<Outcome[]> {
    const remote = steps.filter((s) => this.deps.def.classOf(s.op) === "exclusive").length;
    if (remote >= 2) {
      const t = await this.topology(false, origin).catch(() => null);
      if (t?.leader.name) {
        try {
          return await this.send(origin, t.leader.name, "sequence", { steps, origin }, this.deps.config.opTimeoutMs);
        } catch (e) {
          return steps.map(() => failureOf(e));
        }
      }
    }
    const out: Outcome[] = [];
    for (const s of steps) out.push(await this.call(origin, s.op, s.args, { key: s.key }));
    return out;
  }

  // ---- lifecycle ---------------------------------------------------------------

  /** Create the object unless it exists. Safe to repeat, and to race: one object is made and nothing is erased. */
  async create(params: unknown): Promise<{ created: boolean; epoch: number }> {
    const r = await this.admin<{ created: boolean; epoch: number }>(this.dir, "create", { params });
    await this.refresh();
    return r;
  }

  /**
   * Remove the object and its data. Calls fail with `not_found` until it is
   * created again. It first looks up which object exists, and removes that one: if
   * somebody makes a new one after the lookup, that one stays.
   *
   * When it returns, no node acknowledges calls any more. `silent` lists the
   * nodes that did not confirm this: they were unreachable, and until they are
   * back a router with an old route may get answers from them, which are lost.
   * If the leader is in the list, a copy that it had just started may be missing.
   */
  async destroy(): Promise<{ destroyed: boolean; silent: string[] }> {
    const t = await this.admin<Topology | null>(this.dir, "topology", null);
    if (!t || t.destroyed) return { destroyed: false, silent: [] };
    const r = await this.admin<{ destroyed: boolean; silent: string[] }>(this.dir, "destroy", { epoch: t.epoch });
    await this.refresh();
    return r;
  }

  /**
   * Erase the object, if there is one, and start it again. To make sure an
   * object exists, use `create`. When it returns, no node of the old object
   * answers any more, except those in `silent`, as for `destroy`.
   */
  async reset(params: unknown): Promise<{ silent: string[] }> {
    const { silent = [] } = await this.admin<{ silent?: string[] }>(this.dir, "reset", { params });
    await this.refresh();
    return { silent };
  }

  /** Leader-side stats plus this router's view of rates and latency. */
  async stats() {
    const t = await this.topology();
    const leader = t?.leader.name ? await this.admin<any>(t.leader.name, "stats", null) : null;
    return { leader, client: this.window.summary(this.deps.clock.now()) };
  }

  /**
   * A consistent snapshot of the state and of where every escrow token is, for
   * invariant checks. Ops at the leader pause while it is taken. Check
   * `consistent`; if it is false, `missing` and `problems` say why.
   */
  async audit(): Promise<Audit | null> {
    const t = await this.newest();
    if (!t?.leader.name) return null;
    return this.admin(t.leader.name, "audit", null);
  }

  /** Ask the leader to hand off to `region` now (tests and demos). */
  async moveLeader(region: Region): Promise<void> {
    if (!this.deps.latency.regions.includes(region)) throw new ElasticError("bad_argument", `unknown region ${region}`);
    const t = await this.newest();
    if (t?.leader.name) await this.admin(t.leader.name, "moveTo", { region });
    await this.refresh();
  }

  private async newest(): Promise<Topology | null> {
    const t = await this.topology(true);
    return t && this.topo;
  }

  private async admin<T>(to: string, method: string, args: unknown): Promise<T> {
    try {
      return await this.send<T>(this.deps.config.home, to, method, args, 3 * this.deps.config.opTimeoutMs);
    } catch (e) {
      throw ElasticError.from(e) ?? new ElasticError("unreachable", `${method}: ${e}`, "unknown");
    }
  }

  /** Fetch the topology now, or on the next call if that fails. */
  private async refresh(): Promise<void> {
    await this.topology(true).catch(() => (this.fetchedAt = -Infinity));
  }
}
