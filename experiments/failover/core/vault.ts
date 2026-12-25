/**
 * A vault: one of the (usually three) witnesses that hold an object's log, each
 * in another region. A leader's write counts once a majority of the vaults has
 * it on disk, so the object survives the loss of any minority of regions.
 *
 * This is the acceptor of Multi-Paxos with one twist: the log entries are the
 * rows that a node's journal writes, and what a vault keeps is the table they
 * add up to, not the entries. A new leader reads the table of a majority,
 * takes the newest, and goes on from there. To the leader it is a restart.
 *
 * Rules, for each log on its own:
 *  1. A vault promises a ballot only if it is higher than any it has promised.
 *  2. It takes rows only under the highest ballot it has promised.
 *  3. What it answered is on disk before the answer leaves.
 *  4. While the lease it gave to a holder runs on its own clock, it promises
 *     nothing to anybody else. This is what lets a leader answer without a
 *     round trip. No write depends on it.
 *
 * A vault also notices that a leader has gone (the lease ran out and nobody
 * gave it back), and starts a new one in its own region.
 */
import { DurableNode } from "./durable.js";
import { type Deps, type Topology, names } from "./node.js";

/** Who writes: life of the object, generation of the leader, incarnation of that leader's process, its name. */
export interface Ballot {
  epoch: number;
  gen: number;
  inc: number;
  name: string;
}

/** Below 0: `a` is older. Two different names never share an (epoch, gen): see `outranks`. */
export const order = (a: Ballot, b: Ballot) => a.epoch - b.epoch || a.gen - b.gen || a.inc - b.inc;
const sameBallot = (a: Ballot | null, b: Ballot) => a !== null && order(a, b) === 0 && a.name === b.name;
/** May `b` be promised after `a`? The first name to get a generation at this vault keeps it. */
const outranks = (b: Ballot, a: Ballot | null) =>
  !a || b.epoch > a.epoch || (b.epoch === a.epoch && (b.gen > a.gen || (b.gen === a.gen && b.name === a.name && b.inc > a.inc)));

export type Rows = Record<string, unknown>;
export interface Entry {
  i: number;
  rows: Rows;
}
export interface Accepted {
  b: Ballot;
  i: number;
}
export type VaultReply =
  | { ok: true; i: number; acc?: Accepted | null; kv?: Rows }
  | {
      ok: false;
      /** The highest ballot promised here, and the one whose rows are here. */
      by?: Ballot | null;
      acc?: Accepted | null;
      /** Somebody else's lease: ask again after this many ms. */
      wait?: number;
      /** This vault lacks earlier rows: send everything. */
      need?: true;
    };
export interface Who {
  acc: Accepted | null;
  promised: Ballot | null;
  /** The holder has not said that it went to sleep. */
  leased: boolean;
  /** ms left of its lease here. */
  left: number;
  topo: Topology | null;
}

interface Log {
  promised: Ballot | null;
  acc: Accepted | null;
  kv: Map<string, unknown>;
  leased: boolean;
  leaseUntil: number;
  /** Of this ballot. A holder that gives its lease back starts a new session; messages of an older one change no lease. */
  session: number;
  topo: Topology | null;
}

/** The log of the object's leader. A copy's log is called by the copy's name. */
export const LEADER_LOG = "leader";
/** Vaults try to replace a leader one after the other, this far apart: longer than an election takes, or two of them split the votes. */
const STAGGER_MS = 500;
const WATCH_MS = 100;

export class Vault extends DurableNode {
  private logs = new Map<string, Log>();
  private electing: Promise<{ ok: boolean; leader?: string }> | null = null;
  private watching = false;
  private readonly obj: string;
  private notBefore = 0;
  /** The last candidate that heard "yes, I would". */
  private courted: { name: string; until: number } | null = null;

  constructor(name: string, deps: Deps) {
    super(name, deps);
    this.obj = names.parse(name).obj;
  }

  // The base class's journal is not used: rows go to storage as they are.
  protected sections() {
    return {};
  }
  protected base() {
    return null;
  }

  protected async recover() {
    const rows = await this.deps.storage.list!("v|");
    const now = this.deps.clock.now();
    for (const [key, v] of rows) {
      const [, log, kind, ...rest] = key.split("|") as [string, string, string, ...string[]];
      const l = this.log(decodeURIComponent(log));
      if (kind === "k") l.kv.set(rest.join("|"), v);
      else Object.assign(l, v);
    }
    // How long ago the last lease was given is not on disk: it may have been just now.
    for (const l of this.logs.values()) l.leaseUntil = l.leased ? now + this.deps.config.failover.leaseMs : 0;
    this.watch();
  }

  private log(id: string): Log {
    let l = this.logs.get(id);
    if (!l) this.logs.set(id, (l = { promised: null, acc: null, kv: new Map(), leased: false, leaseUntil: 0, session: 0, topo: null }));
    return l;
  }

  protected async dispatch(method: string, m: any): Promise<unknown> {
    switch (method) {
      case "promise": return this.promise(m);
      case "install": return this.install(m);
      case "append": return this.append(m);
      case "who": return this.who(m.log ?? LEADER_LOG);
      // While a lease is on the books, `tick` watches over it, and keeps the vaults from running at the same time.
      case "elect": return this.logs.get(LEADER_LOG)?.leased ? { ok: false } : this.elect(m.instead);
      default: throw new Error(`vault: unknown method ${method}`);
    }
  }

  /** The highest life of the object seen here. Nothing of an older one is taken any more, a copy's log included. */
  private floor(): Ballot | null {
    return this.logs.get(LEADER_LOG)?.promised ?? null;
  }
  private outlived(b: Ballot): boolean {
    return (this.floor()?.epoch ?? 0) > b.epoch;
  }

  /** `dry`: would you? Asked first, so that a node that cannot win disturbs nobody. */
  private async promise(m: { log: string; b: Ballot; dry?: boolean }): Promise<VaultReply> {
    const l = this.logs.get(m.log) ?? this.log(m.log);
    if (this.outlived(m.b)) return { ok: false, by: this.floor(), acc: null };
    if (!outranks(m.b, l.promised)) return { ok: false, by: l.promised, acc: l.acc };
    const left = l.leaseUntil - this.deps.clock.now();
    // The host replaces a node under its own name only once the old one gets no more events.
    if (l.leased && left > 0 && l.acc && l.acc.b.name !== m.b.name && l.acc.b.epoch === m.b.epoch) return { ok: false, by: l.promised, acc: l.acc, wait: left };
    if (m.dry) {
      // Only manners: two candidates at once would get one real promise each, and neither a majority.
      // So the one whose region comes first in `vaults` goes first.
      const now = this.deps.clock.now();
      const { vaults } = this.deps.config.failover;
      const place = (name: string) => (vaults.indexOf(names.regionOf(name)) + vaults.length + 1) % (vaults.length + 1);
      const c = this.courted;
      if (c && now < c.until && place(c.name) < place(m.b.name)) return { ok: false, by: l.promised, acc: l.acc };
      if (m.log === LEADER_LOG) this.courted = { name: m.b.name, until: now + STAGGER_MS };
      return { ok: true, i: l.acc?.i ?? 0 };
    }
    l.promised = m.b;
    this.save(m.log);
    const answer: VaultReply = { ok: true, i: l.acc?.i ?? 0, acc: l.acc, kv: Object.fromEntries(l.kv) };
    await this.flush();
    return answer;
  }

  /** Replace the table: how a ballot starts, and how a vault that missed something catches up. */
  private async install(m: { log: string; b: Ballot; i: number; kv: Rows; lease: boolean; session: number; topo?: Topology }): Promise<VaultReply> {
    const l = this.log(m.log);
    if (this.outlived(m.b)) return { ok: false, by: this.floor(), acc: null };
    if (!sameBallot(l.promised, m.b) && !outranks(m.b, l.promised)) return { ok: false, by: l.promised, acc: l.acc };
    if (!(sameBallot(l.acc?.b ?? null, m.b) && l.acc!.i >= m.i)) {
      for (const k of l.kv.keys()) if (!Object.hasOwn(m.kv, k)) this.put(m.log, k, undefined);
      l.kv = new Map();
      for (const [k, v] of Object.entries(m.kv)) if (v !== undefined) l.kv.set(k, v), this.put(m.log, k, v);
      if (!sameBallot(l.acc?.b ?? null, m.b)) (l.leased = false), (l.leaseUntil = l.session = 0);
      l.promised = m.b;
      l.acc = { b: m.b, i: m.i };
      this.save(m.log);
    }
    this.grant(m.log, l, m);
    const i = l.acc!.i;
    await this.flush();
    return { ok: true, i };
  }

  /** Take the next rows. With none it only renews the lease, or gives it back. */
  private async append(m: { log: string; b: Ballot; entries: Entry[]; lease: boolean; session: number; release?: boolean; topo?: Topology }): Promise<VaultReply> {
    const l = this.log(m.log);
    if (this.outlived(m.b)) return { ok: false, by: this.floor(), acc: null };
    if (l.promised && !sameBallot(l.promised, m.b) && !outranks(m.b, l.promised)) return { ok: false, by: l.promised, acc: l.acc };
    if (!sameBallot(l.acc?.b ?? null, m.b)) return { ok: false, need: true };
    for (const e of m.entries) {
      if (e.i <= l.acc!.i) continue; // a repeat
      if (e.i !== l.acc!.i + 1) return { ok: false, need: true };
      for (const [k, v] of Object.entries(e.rows)) {
        if (v === undefined) l.kv.delete(k);
        else l.kv.set(k, v);
        this.put(m.log, k, v);
      }
      l.acc = { b: m.b, i: e.i };
      this.save(m.log);
    }
    if (m.release) {
      if (m.session >= l.session) {
        l.leaseUntil = 0;
        l.leased = false;
        l.session = m.session + 1;
        this.save(m.log);
      }
    } else this.grant(m.log, l, m);
    const i = l.acc!.i;
    await this.flush();
    return { ok: true, i };
  }

  private grant(log: string, l: Log, { lease, session, topo }: { lease: boolean; session: number; topo?: Topology }) {
    if (topo && topo.version !== l.topo?.version) (l.topo = topo), this.save(log);
    if (!lease || session < l.session) return;
    if (!l.leased || l.session !== session) (l.leased = true), (l.session = session), this.save(log);
    l.leaseUntil = this.deps.clock.now() + this.deps.config.failover.leaseMs;
    this.watch();
  }

  /** Only a hint: a vault that was cut off names an old leader, which then knows or finds out that it is old. */
  private who(log: string): Who {
    const l = this.log(log);
    const lead = l.acc?.b;
    let topo = l.topo;
    if (lead && log === LEADER_LOG && topo?.leader.name !== lead.name) {
      const copies = topo?.epoch === lead.epoch ? topo.copies : [];
      topo = { epoch: lead.epoch, version: topo?.epoch === lead.epoch ? topo.version : 0, leader: { name: lead.name, region: names.regionOf(lead.name) }, copies };
    }
    return { acc: l.acc, promised: l.promised, leased: l.leased, left: Math.max(0, l.leaseUntil - this.deps.clock.now()), topo };
  }

  // ---- replacing a leader ----------------------------------------------------

  private watch() {
    const on = this.logs.get(LEADER_LOG)?.leased === true;
    if (on === this.watching) return;
    this.watching = on;
    this.deps.setTick(on ? WATCH_MS : null);
  }

  async tick(): Promise<void> {
    this.watch();
    const l = this.logs.get(LEADER_LOG);
    const now = this.deps.clock.now();
    if (!l?.leased || !l.acc || now < this.notBefore) return;
    // Its own region is probably gone as well, so that one tries last.
    const gone = names.regionOf(l.acc.b.name);
    const rank = [...this.deps.config.failover.vaults].sort((a, b) => Number(a === gone) - Number(b === gone)).indexOf(this.region);
    if (now < l.leaseUntil + rank * STAGGER_MS) return;
    await this.elect().catch(() => {});
    this.notBefore = this.deps.clock.now() + this.deps.rand() * 2 * STAGGER_MS;
  }

  /** Start a leader here, unless somebody holds a lease. `instead`: only if this one still leads. */
  private elect(instead?: string): Promise<{ ok: boolean; leader?: string }> {
    const l = this.logs.get(LEADER_LOG);
    if (!l?.acc) return Promise.resolve({ ok: false });
    const holder = l.acc.b;
    if (l.leaseUntil > this.deps.clock.now() || (instead !== undefined && holder.name !== instead)) return Promise.resolve({ ok: false, leader: holder.name });
    this.electing ??= (async () => {
      const top = l.promised && order(l.promised, holder) > 0 ? l.promised : holder;
      const name = names.leader(this.obj, holder.epoch, this.region, top.gen + 1);
      const r = await this.send<{ ok: boolean; leader: string }>(name, "campaign", {}, { ms: this.deps.config.opTimeoutMs });
      return { ok: r.ok, leader: r.leader };
    })().finally(() => (this.electing = null));
    return this.electing;
  }

  // ---- disk --------------------------------------------------------------------

  private dirty: Rows = {};
  private writing: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  private put(log: string, key: string, v: unknown) {
    this.dirty[`v|${encodeURIComponent(log)}|k|${key}`] = v;
  }
  private save(log: string) {
    const { promised, acc, leased, session, topo } = this.log(log);
    this.dirty[`v|${encodeURIComponent(log)}|m`] = { promised, acc, leased, session, topo };
  }

  /** Resolves once everything changed so far is on disk. One write at a time, so rows land in order. */
  private flush(): Promise<void> | undefined {
    if (!Object.keys(this.dirty).length) return this.next ?? this.writing ?? undefined;
    this.next ??= (async () => {
      await this.writing;
      this.next = null;
      const rows = this.dirty;
      this.dirty = {};
      this.writing = this.deps.storage.write!(rows);
      try {
        await this.writing;
      } catch (e) {
        this.deps.fatal?.(e as Error); // memory is ahead of the disk
        throw e;
      } finally {
        this.writing = null;
      }
    })();
    return this.next;
  }
}
