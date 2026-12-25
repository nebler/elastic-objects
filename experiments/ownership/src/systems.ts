/**
 * The systems that are compared, behind one interface for buyers.
 *
 *  Fixed  every seat is decided by the leader of one fixed object.
 *         A: one object for all. B: one object per section. S: one per region,
 *         each with a fixed set of rows from every section.
 *  Owned  one object, whose blocks of seats are owned by copies and move.
 */
import type { Answer, Given, Own, SlotsOptions, Where } from "./slots.js";
import { type Venue, blockOf, blocksIn, sectionOf } from "./venue.js";
import { Failed, type World } from "./world.js";

export type Result =
  | { kind: "ok"; seats: number[]; at: string }
  | { kind: "none"; gone: boolean }
  | { kind: "taken"; seat: number; rev: number }
  | { kind: "expired" }
  /** `ran`: whether it may have happened all the same. */
  | { kind: "failed"; code: string; ran: "no" | "unknown" };

export interface System {
  start(): Promise<void>;
  /** `n` neighbours, anywhere in the section (null: in the venue). */
  hold(region: string, h: string, section: number | null, n: number): Promise<Result>;
  holdSeats(region: string, h: string, seats: number[]): Promise<Result>;
  pay(region: string, h: string, seats: number[], at: string): Promise<Result>;
  cancel(region: string, h: string, seats: number[], at: string): Promise<Result>;
  readonly moves: { blocks: number; asks: number };
}

const failed = (e: unknown): Result => {
  if (e instanceof Failed) return { kind: "failed", code: e.code, ran: e.ran };
  throw e;
};

// ---- fixed objects ----------------------------------------------------------------

export interface FixedObject {
  id: string;
  /** Where its leader is. */
  region: string;
  blocks: ReadonlySet<number>;
}

export class Fixed implements System {
  readonly moves = { blocks: 0, asks: 0 };
  private leaders = new Map<string, string>();
  private byBlock = new Map<number, FixedObject>();
  /** Sold out for good, learned from answers. Each region's routers share what they know, as for all systems. */
  private gone = new Set<string>();

  constructor(private w: World, private v: Venue, private objects: FixedObject[], private holdMs: number) {
    for (const o of objects) for (const b of o.blocks) this.byBlock.set(b, o);
  }
  async start() {
    for (const o of this.objects) this.leaders.set(o.id, (await this.w.start(o.id, 0, o.region)).leader);
  }
  async hold(region: string, h: string, section: number | null, n: number): Promise<Result> {
    const has = new Set(blocksIn(this.v, section).map((b) => this.byBlock.get(b)!));
    let list = [...has].filter((o) => !this.gone.has(`${region} ${o.id} ${section} ${n}`));
    if (!list.length) return { kind: "none", gone: true };
    const { latency, rand } = this.w.sim;
    // Nearest first; among equals (objects per section) start anywhere.
    const turn = Math.floor(rand() * list.length);
    list = [...list.slice(turn), ...list.slice(0, turn)].sort((a, b) => latency.rttMs(region, a.region) - latency.rttMs(region, b.region));
    let gone = true;
    /** An object that does not answer: ask the others, but do not say "none left". */
    let silent: Failed | null = null;
    for (const o of list) {
      try {
        const a = await this.w.send<Answer>(region, this.leaders.get(o.id)!, "hold", { h, section, n, ms: this.holdMs });
        if ("ok" in a) return { kind: "ok", seats: a.seats, at: this.leaders.get(o.id)! };
        if ("short" in a && a.gone) this.gone.add(`${region} ${o.id} ${section} ${n}`);
        else gone = false;
      } catch (e) {
        if (!(e instanceof Failed) || e.code !== "unreachable") return failed(e);
        silent = e;
      }
    }
    return silent ? failed(silent) : { kind: "none", gone };
  }
  private async at(region: string, op: string, h: string, seats: number[]): Promise<Result> {
    const to = this.leaders.get(this.byBlock.get(blockOf(this.v, seats[0]!))!.id)!;
    try {
      const a = await this.w.send<Answer>(region, to, op, { h, seats, ms: this.holdMs });
      return plain(a, to);
    } catch (e) {
      return failed(e);
    }
  }
  holdSeats = (region: string, h: string, seats: number[]) => this.at(region, "holdSeats", h, seats);
  pay = (region: string, h: string, seats: number[]) => this.at(region, "pay", h, seats);
  cancel = (region: string, h: string, seats: number[]) => this.at(region, "cancel", h, seats);
}

const plain = (a: Answer, at: string): Result => {
  if ("ok" in a) return { kind: "ok", seats: a.seats, at };
  if ("taken" in a) return { kind: "taken", seat: a.seat, rev: a.rev };
  if ("expired" in a) return { kind: "expired" };
  throw new Error(`unexpected answer ${JSON.stringify(a)}`);
};

// ---- owned by copies ---------------------------------------------------------------

export interface OwnedOptions {
  holdMs: number;
  copiesPerRegion?: number;
  /** As in the runtime's escrow defaults: ask for this much demand, and again when less than `lowMs` of it is left. */
  horizonMs?: number;
  lowMs?: number;
  noneMs?: number;
  minSeats?: number;
  mutant?: SlotsOptions["mutant"];
}

/** Rounds of asking other owners before the answer is "busy". */
const ROUNDS = 4;
const TRIES = 6;

export class Owned implements System {
  readonly moves = { blocks: 0, asks: 0 };
  leader = "";
  copies: { name: string; region: string }[] = [];
  private refills = new Map<string, Promise<"got" | "none" | "busy" | Failed>>();
  private noneUntil = new Map<string, number>();
  private gone = new Set<string>();
  private demand = new Map<string, { at: number; n: number }>();
  private quietUntil = new Map<string, number>();
  private readonly o: Required<Omit<OwnedOptions, "mutant">> & { mutant?: SlotsOptions["mutant"] };

  constructor(private w: World, private v: Venue, o: OwnedOptions) {
    this.o = { copiesPerRegion: 1, horizonMs: 1000, lowMs: 300, noneMs: 100, minSeats: 4, ...Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)), holdMs: o.holdMs };
  }

  async start() {
    ({ leader: this.leader, copies: this.copies } = await this.w.start("", this.o.copiesPerRegion));
  }
  /** After a leader move, or when a node says that it is retired. */
  async refresh(from: string) {
    const t = await this.w.sim.client.topology(true, from).catch(() => null);
    if (t?.leader.name) [this.leader, this.copies] = [t.leader.name, t.copies];
  }

  /** One copy for a section, so that a region's blocks of it are together. */
  copyFor(region: string, section: number | null): string {
    const here = this.copies.filter((c) => c.region === region);
    if (!here.length) return this.leader;
    return here[section === null ? Math.floor(this.w.sim.rand() * here.length) : section % here.length]!.name;
  }

  private async send<T>(from: string, to: string, op: string, args: unknown): Promise<T> {
    try {
      return await this.w.send<T>(from, to || this.leader, op, args);
    } catch (e) {
      if (e instanceof Failed && e.code === "retired") await this.refresh(from);
      throw e;
    }
  }

  private wanted(key: string, n: number): number {
    const now = this.w.clock.t;
    const d = this.demand.get(key) ?? { at: now, n: 0 };
    d.n = d.n * Math.exp(-(now - d.at) / 1000) + n;
    d.at = now;
    this.demand.set(key, d);
    return d.n;
  }

  async hold(region: string, h: string, section: number | null, n: number): Promise<Result> {
    if (this.gone.has(`${region} ${section} ${n}`)) return { kind: "none", gone: true };
    const copy = this.copyFor(region, section);
    const where = `${copy} ${section}`;
    const perSec = this.wanted(where, n);
    const low = Math.ceil((perSec * this.o.lowMs) / 1000);
    try {
      for (let i = 0; i < TRIES; i++) {
        const a = await this.send<Answer>(region, copy, "hold", { h, section, n, ms: this.o.holdMs, low });
        if ("ok" in a) {
          if (a.left < low && !(this.quietUntil.get(where)! > this.w.clock.t)) void this.refill(region, copy, section, n, null);
          return { kind: "ok", seats: a.seats, at: copy };
        }
        if (!("short" in a)) throw new Error("hold: unexpected answer");
        if (a.gone) {
          this.gone.add(`${region} ${section} ${n}`);
          return { kind: "none", gone: true };
        }
        if (this.noneUntil.get(`${where} ${n}`)! > this.w.clock.t) return { kind: "none", gone: false };
        const r = await this.refill(region, copy, section, n, a);
        if (r === "none") return { kind: "none", gone: false };
        if (r instanceof Failed) return { kind: "failed", code: r.code, ran: "no" }; // this hold did not run anywhere
      }
      return { kind: "failed", code: "busy", ran: "no" };
    } catch (e) {
      return failed(e);
    }
  }

  /**
   * Get blocks for a copy. In the runtime the copy itself would do this, as it
   * borrows units. Those who need the same share one round.
   */
  private refill(region: string, copy: string, section: number | null, n: number, short: Extract<Answer, { short: true }> | null) {
    const key = `${copy} ${section} ${n}`;
    let p = this.refills.get(key);
    if (!p) {
      p = this.refillOnce(region, copy, section, n, short)
        .then((r) => {
          if (r === "none") this.noneUntil.set(key, this.w.clock.t + this.o.noneMs);
          if (r !== "got") this.quietUntil.set(`${copy} ${section}`, this.w.clock.t + 1000);
          return r;
        })
        .finally(() => this.refills.delete(key));
      this.refills.set(key, p);
    }
    return p;
  }

  private async refillOnce(region: string, copy: string, section: number | null, n: number, short: Extract<Answer, { short: true }> | null): Promise<"got" | "none" | "busy" | Failed> {
    const want = Math.max(n, this.o.minSeats, Math.ceil((this.wanted(`${copy} ${section}`, 0) * this.o.horizonMs) / 1000));
    const covered = new Set<number>(short?.mine);
    const hints = new Map<number, Own>();
    let silent: Failed | null = null;
    const ask = async (owner: string): Promise<boolean> => {
      this.moves.asks++;
      try {
        const g = await this.send<Given>(region, owner, "give", { to: copy, section, n, want });
        if ("rows" in g) return await this.absorb(region, owner, copy, g);
        if ("none" in g) {
          for (const b of g.covered) covered.add(b);
          this.learn(hints, g.else);
        }
        return false;
      } catch (e) {
        if (!(e instanceof Failed)) throw e;
        silent = e;
        if (this.o.mutant === "take-back") await this.takeBack(region, owner, copy);
        return false;
      }
    };
    const best = short ? short.ask.find(([owner]) => owner !== copy)?.[0] : "";
    if (best === undefined) return "none"; // every block that is not sold out is ours, and has nothing free
    if (await ask(best)) return "got";
    // "None left" is an answer about every block: each must have been seen full by its owner.
    const open = short?.open ?? [...hints.keys()];
    for (let round = 0; round < ROUNDS; round++) {
      const rest = open.filter((b) => !covered.has(b));
      if (!rest.length) return "none";
      if (!short && round) return "busy"; // nobody waits for this one
      const owners = new Set<string>();
      for (const b of rest) {
        const o = hints.get(b)?.[1];
        if (o !== copy) owners.add(o ?? "");
      }
      if (!owners.size) return "busy"; // on their way to us: the caller looks again
      if (!short) owners.forEach((x) => owners.size > 1 && owners.delete(x));
      silent = null;
      const got = await Promise.all([...owners].map(ask));
      if (got.some(Boolean)) return "got";
      if (silent) return silent;
    }
    return "busy";
  }

  private learn(hints: Map<number, Own>, w: Where) {
    for (const b in w) if (!(hints.get(+b)?.[0]! >= w[b]![0])) hints.set(+b, w[b]!);
  }

  /** Move one block to a copy, whoever owns it. */
  async pull(region: string, block: number, to: string): Promise<boolean> {
    try {
      let owner = (await this.w.send<Own>(region, to, "look", { block }))[1];
      for (let i = 0; i < 3 && owner !== to; i++) {
        const g = await this.send<Given>(region, owner, "yield", { to, block });
        if ("rows" in g) return await this.absorb(region, owner, to, g);
        if ("elsewhere" in g) owner = g.elsewhere[block]![1];
      }
      return owner === to;
    } catch (e) {
      if (e instanceof Failed) return false;
      throw e;
    }
  }

  /** Lost: gossip brings the same. Repeated: changes nothing. */
  private async absorb(region: string, giver: string, copy: string, g: Extract<Given, { rows: unknown }>): Promise<boolean> {
    this.moves.blocks += Object.keys(g.rows).length;
    try {
      await this.send(region, copy, "absorb", g);
      return true;
    } catch (e) {
      if (this.o.mutant === "take-back") await this.send(region, giver, "takeBack", { rows: g.rows }).catch(() => {});
      throw e;
    }
  }

  /** The mutant: no answer came, so the giver keeps what it may have given. */
  private async takeBack(region: string, owner: string, copy: string) {
    const rows: Record<string, unknown> = {};
    for (const b of blocksIn(this.v, null)) {
      const node = this.w.sim.nodes.get(owner || this.leader) as any;
      if (node?.state.rows[b]?.o[1] === copy) rows[b] = 1;
    }
    await this.send(region, owner, "takeBack", { rows }).catch(() => {});
  }

  /** Decide about given seats: at their owner. If they have several owners, one of them must own all first. */
  async decide(region: string, op: string, h: string, seats: number[], start?: string): Promise<Result> {
    let at = start ?? this.copyFor(region, sectionOf(this.v, seats[0]!));
    const known = new Map<number, Own>();
    let ran: "no" | "unknown" = "no";
    try {
      for (let i = 0; i < 2 * TRIES; i++) {
        const a = await this.send<Answer>(region, at, op, { h, seats, ms: this.o.holdMs }).catch((e) => {
          ran = (e as Failed).ran ?? "no";
          throw e;
        });
        if (!("elsewhere" in a)) return plain(a, at);
        this.learn(known, a.elsewhere);
        const blocks = [...new Set(seats.map((s) => blockOf(this.v, s)))];
        const count = new Map<string, number>();
        for (const b of blocks) count.set(known.get(b)![1], (count.get(known.get(b)![1]) ?? 0) + 1);
        const [to] = [...count].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]!;
        // One leader decides nothing for a copy: a copy has to own them, or all of them are the leader's.
        const next = to === "" && count.size > 1 ? [...count.keys()].sort().find((x) => x !== "")! : to;
        if (count.size > 1) {
          for (const b of blocks) {
            const owner = known.get(b)![1];
            if (owner === next) continue;
            this.moves.asks++;
            const g = await this.send<Given>(region, owner, "yield", { to: next, block: b });
            if ("rows" in g) await this.absorb(region, owner, next, g);
            else if ("elsewhere" in g) this.learn(known, g.elsewhere);
          }
        }
        // It says that it is not the owner, and we were told that it is: it has not heard yet, or is restarting.
        if (i > 1) await this.w.clock.sleep(20 * i);
        at = next;
      }
      return { kind: "failed", code: "busy", ran: "no" };
    } catch (e) {
      if (e instanceof Failed) return { kind: "failed", code: e.code, ran };
      throw e;
    }
  }
  holdSeats = (region: string, h: string, seats: number[]) => this.decide(region, "holdSeats", h, seats);
  pay = (region: string, h: string, seats: number[], at: string) => this.decide(region, "pay", h, seats, at);
  cancel = (region: string, h: string, seats: number[], at: string) => this.decide(region, "cancel", h, seats, at);
}
