/**
 * Storage that survives the loss of a region: a `NodeStorage` whose writes are
 * durable once a majority of the object's vaults has them.
 *
 * A node on top of it needs no other change to be replaced. Its journal
 * already holds back every answer until the write before it is durable, and it
 * already rebuilds itself from its journal. So "another node takes over" is
 * "the node restarts", on another machine and under another name.
 *
 * Opening it is an election: ask a majority to promise a higher ballot, take
 * the newest table any of them has, and write it back under the new ballot.
 * From then on the former holder can no longer write.
 */
import { within } from "./clock.js";
import { PROTOCOL, seal, tokenOf } from "./envelope.js";
import { ElasticError } from "./errors.js";
import { type Deps, type NodeStorage, type Topology, names } from "./node.js";
import { type Accepted, type Ballot, type Entry, type Rows, type VaultReply, order } from "./vault.js";

/** Somebody else holds the log. */
export class Superseded extends ElasticError {
  constructor(readonly by: Ballot) {
    super("unreachable", `${by.name} has taken over`);
  }
}

interface Peer {
  name: string;
  /** It has our ballot, and rows up to `acked`. */
  current: boolean;
  acked: number;
  /** Our clock when we sent the last message that it accepted. */
  sentOk: number;
  busy: boolean;
  beat: boolean;
  release: boolean;
  /** It has promised a ballot above ours. */
  lost: boolean;
}

const KEEP_ENTRIES = 256;
/** Names the node whose journal wrote the rows. */
const OWNER = "owner";

export class QuorumStorage implements NodeStorage {
  /** Whose rows we found, if not our own. */
  previous: string | null = null;
  /** Rounds of writes, and vault messages, for the cost figures. */
  readonly stats = { writes: 0, messages: 0 };
  private b: Ballot;
  private peers: Peer[];
  private kv = new Map<string, unknown>();
  private index = 0;
  private entries: Entry[] = [];
  private ready = false;
  private closed: ElasticError | null = null;
  private opening: Promise<void> | null = null;
  private waiters: { i: number; ok: () => void; no: (e: Error) => void }[] = [];
  private renewals: { since: number; ok: () => void; no: (e: Error) => void }[] = [];
  private beating = false;
  /** Counts the times we gave the lease back, so that a vault can tell a late message from a new one. */
  private session = 0;
  private topo: Topology | undefined;
  private readonly majority: number;

  constructor(
    private deps: Deps,
    private o: { obj: string; log: string; name: string; region: string; epoch: number; gen: number; lease: boolean },
  ) {
    const { vaults } = deps.config.failover;
    this.majority = Math.floor(vaults.length / 2) + 1;
    this.b = { epoch: o.epoch, gen: o.gen, inc: 0, name: o.name };
    this.peers = vaults.map((r) => ({ name: names.vault(o.obj, r), current: false, acked: -1, sentOk: -Infinity, busy: false, beat: false, release: false, lost: false }));
  }

  // ---- NodeStorage -------------------------------------------------------------

  async get(key: string): Promise<unknown> {
    await this.open();
    return this.kv.get(key);
  }

  put(key: string, value: unknown): Promise<void> {
    return this.write({ [key]: value });
  }

  async write(rows: Rows): Promise<void> {
    await this.open();
    if (this.closed) throw this.closed;
    this.stats.writes++;
    // In the same step as the first write of a new holder: until then the table is still its predecessor's.
    if (this.kv.get(OWNER) !== this.o.name) rows = { ...rows, [OWNER]: this.o.name };
    const i = ++this.index;
    for (const [k, v] of Object.entries(rows)) v === undefined ? this.kv.delete(k) : this.kv.set(k, v);
    this.entries.push({ i, rows });
    if (this.entries.length > KEEP_ENTRIES) this.entries.shift();
    const done = new Promise<void>((ok, no) => this.waiters.push({ i, ok, no }));
    for (const p of this.peers) this.kick(p);
    return done;
  }

  /** Set once somebody else has our place. */
  get replacedBy(): Ballot | null {
    return this.closed instanceof Superseded ? this.closed.by : null;
  }

  // ---- the lease ---------------------------------------------------------------

  /**
   * No other node can have been promised our place yet: a majority gave us
   * `leaseMs` after we sent, and each waits that long on its own clock. Ours may run
   * slow and theirs fast, by `clockDrift` each, so we count a little less.
   */
  valid(): boolean {
    return !this.closed && this.ready && this.deps.clock.now() < this.confirmedAt() + this.leaseMs;
  }

  private get leaseMs() {
    const { leaseMs, clockDrift: d } = this.deps.config.failover;
    return (leaseMs * (1 - d)) / (1 + d);
  }

  /** The latest moment (of sending) at which a majority still followed us. */
  private confirmedAt(): number {
    return this.peers.map((p) => p.sentOk).sort((a, b) => b - a)[this.majority - 1]!;
  }

  /** Resolves once a majority has confirmed, after this call, that nobody has replaced us. Needs no clock. */
  async renew(): Promise<void> {
    await this.open();
    if (this.closed) throw this.closed;
    const since = this.deps.clock.now();
    const done = new Promise<void>((ok, no) => this.renewals.push({ since, ok, no }));
    this.beat();
    return done;
  }

  private beat() {
    for (const p of this.peers) {
      p.beat = true;
      p.release = false;
      this.kick(p);
    }
  }

  /** Renew the lease from time to time, until `release`. Writes renew it too. */
  keep(): void {
    if (this.beating || !this.o.lease) return;
    this.beating = true;
    void (async () => {
      const { clock, config } = this.deps;
      const { heartbeatMs } = config.failover;
      while (this.beating && !this.closed) {
        for (const p of this.peers) if (clock.now() - p.sentOk >= heartbeatMs) (p.beat = true), this.kick(p);
        await clock.sleep(heartbeatMs / 2);
      }
      this.beating = false;
    })();
  }

  /** Give the lease back: nobody will miss us, and whoever comes next need not wait. */
  release(): Promise<void> {
    this.beating = false;
    this.session++;
    return this.each((p) => {
      p.sentOk = -Infinity;
      p.release = true;
      p.beat = true;
      this.kick(p);
      return this.quiet(p);
    });
  }

  private async quiet(p: Peer) {
    const until = this.deps.clock.now() + this.deps.config.failover.ackMs;
    while (p.busy && this.deps.clock.now() < until) await this.deps.clock.sleep(1);
    if (p.busy) throw new Error("no answer");
  }

  /** Resolves when a majority has succeeded, or all have answered. */
  private each(f: (p: Peer) => Promise<unknown>): Promise<void> {
    return new Promise((done) => {
      let [ok, left] = [0, this.peers.length];
      for (const p of this.peers) {
        void f(p).then(() => ok++, () => {}).then(() => {
          left--;
          if (ok >= this.majority || left === 0) done();
        });
      }
    });
  }

  /** Shown to routers and copies that ask a vault who leads. */
  publish(topo: Topology): void {
    this.topo = topo;
    if (this.ready && !this.closed) this.beat();
  }

  /** Stop writing, e.g. because we handed over. */
  close(why = new ElasticError("unreachable", `${this.o.name} no longer leads`)): void {
    this.closed ??= why;
    this.beating = false;
    for (const w of [...this.waiters.splice(0), ...this.renewals.splice(0)]) w.no(this.closed);
  }

  // ---- opening: the election -----------------------------------------------------

  open(): Promise<void> {
    if (this.ready) return Promise.resolve();
    this.opening ??= this.campaign().finally(() => (this.opening = null));
    return this.opening;
  }

  private async campaign(): Promise<void> {
    const { clock, config } = this.deps;
    const until = clock.now() + config.failover.leaseMs;
    for (let n = 0; ; n++) {
      this.b = { ...this.b, inc: this.b.inc + 1 };
      if (n > 0 && clock.now() > until) throw new ElasticError("unreachable", `${this.o.name} cannot get a majority of the vaults`);
      if (!(await this.round({ dry: true }))) continue;
      const got = await this.round({});
      if (!got) continue;
      let best: { acc: Accepted; kv: Rows } | null = null;
      for (const r of got) {
        if (!r.acc || r.acc.b.epoch < this.b.epoch) continue; // another life of the object: start from nothing
        if (!best || order(r.acc.b, best.acc.b) > 0 || (order(r.acc.b, best.acc.b) === 0 && r.acc.i > best.acc.i)) best = { acc: r.acc, kv: r.kv! };
      }
      this.kv = new Map(Object.entries(best?.kv ?? {}));
      this.index = best?.acc.i ?? 0;
      const owner = this.kv.get(OWNER) as string | undefined;
      this.previous = owner !== undefined && owner !== this.o.name ? owner : null;
      this.entries = [];
      for (const p of this.peers) Object.assign(p, { current: false, acked: -1, sentOk: -Infinity, lost: false });
      const since = clock.now();
      const done = new Promise<void>((ok, no) => this.renewals.push({ since, ok, no }));
      this.ready = true;
      for (const p of this.peers) this.kick(p);
      try {
        return await within(clock, 2 * config.failover.ackMs, done, "install");
      } catch (e) {
        this.ready = false;
        this.renewals = [];
        if (this.closed) throw this.closed;
        throw e;
      }
    }
  }

  /** Ask everybody for a promise. Null: try again with a higher ballot. Throws if there is no point. */
  private async round(o: { dry?: true }): Promise<(VaultReply & { ok: true })[] | null> {
    const yes: (VaultReply & { ok: true })[] = [];
    const no: (VaultReply & { ok: false })[] = [];
    await new Promise<void>((done) => {
      let left = this.peers.length;
      for (const p of this.peers) {
        void this.call(p, "promise", { log: this.o.log, b: this.b, ...o })
          .then((r) => void (r.ok ? yes.push(r) : no.push(r)), () => {})
          .then(() => {
            left--;
            if (yes.length >= this.majority || yes.length + left < this.majority) done();
          });
      }
    });
    if (yes.length >= this.majority) return yes.slice();
    let again = false;
    for (const r of no) {
      const top = r.acc?.b;
      // Its rows are there, so it had a majority: that one leads, or did.
      if (top && (top.epoch > this.b.epoch || (top.epoch === this.b.epoch && top.gen > this.b.gen))) throw new Superseded(top);
      if (r.by && r.by.epoch > this.b.epoch) throw new Superseded(r.by);
      if (r.by?.name === this.b.name && r.by.gen === this.b.gen && r.by.inc >= this.b.inc) (this.b = { ...this.b, inc: r.by.inc }), (again = true);
    }
    // Also if somebody holds a lease. Waiting for its end would depose a leader that only went to sleep.
    if (!again) throw new ElasticError("unreachable", `${this.o.name} cannot get a majority of the vaults`);
    return null;
  }

  // ---- keeping the vaults in step --------------------------------------------------

  private call(p: Peer, method: string, args: Record<string, unknown>): Promise<VaultReply> {
    const { net, clock, config, secret } = this.deps;
    const a = tokenOf(secret);
    this.stats.messages++;
    return within(clock, config.failover.ackMs, net.call<VaultReply>(this.o.region, p.name, method, seal(args, { p: PROTOCOL, ...(a === undefined ? {} : { a }) })), `${method} → ${p.name}`);
  }

  private kick(p: Peer) {
    if (p.busy || p.lost || !this.ready || this.closed) return;
    p.busy = true;
    const { b } = this;
    void this.sync(p).finally(() => {
      p.busy = false;
      if (this.b !== b) this.kick(p); // we ran for election again meanwhile
    });
  }

  /** Send this vault what it lacks, one message at a time. */
  private async sync(p: Peer): Promise<void> {
    const { clock } = this.deps;
    const { b } = this;
    const { log, lease } = this.o;
    for (let fails = 0; !this.closed && this.ready && (p.beat || !p.current || p.acked < this.index); ) {
      const sentAt = clock.now();
      const release = p.release;
      const { session } = this;
      p.beat = p.release = false;
      const first = this.entries.findIndex((e) => e.i === p.acked + 1);
      const whole = !p.current || (p.acked < this.index && first < 0);
      const common = { log, b, lease, session: release ? session - 1 : session, topo: this.topo };
      let r: VaultReply;
      try {
        r = whole
          ? await this.call(p, "install", { ...common, i: this.index, kv: Object.fromEntries(this.kv) })
          : await this.call(p, "append", { ...common, release, entries: p.acked < this.index ? this.entries.slice(first) : [] });
      } catch {
        // Nobody waits for this vault, and the next write or heartbeat tries it again.
        if (++fails >= 3 && !this.waiters.length && !this.renewals.length) return;
        await clock.sleep(Math.min(1000, 50 * 2 ** fails));
        continue;
      }
      if (this.b !== b) return;
      if (r.ok) {
        fails = 0;
        p.current = true;
        p.acked = Math.max(p.acked, r.i);
        if (!release && session === this.session) p.sentOk = Math.max(p.sentOk, sentAt);
        this.settle();
      } else if (r.need) p.current = false;
      else return this.refused(p, r);
    }
  }

  private settle() {
    const acked = this.peers.map((p) => (p.current ? p.acked : -1)).sort((a, b) => b - a)[this.majority - 1]!;
    while (this.waiters[0] && this.waiters[0].i <= acked) this.waiters.shift()!.ok();
    const at = this.confirmedAt();
    this.renewals = this.renewals.filter((r) => (at >= r.since ? (r.ok(), false) : true));
  }

  private refused(p: Peer, r: VaultReply & { ok: false }) {
    p.lost = true;
    p.sentOk = -Infinity;
    const theirs = r.acc?.b;
    const gone = theirs && order(theirs, this.b) > 0 ? theirs : r.by && r.by.epoch > this.b.epoch ? r.by : null;
    // One vault's promise to somebody else does not depose us: that one may have failed.
    if (!gone && this.peers.length - this.peers.filter((x) => x.lost).length >= this.majority) return;
    // A write that waits fails now, and its node starts again and finds out who leads.
    this.close(new Superseded(gone ?? r.by!));
  }
}
