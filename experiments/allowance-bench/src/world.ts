/**
 * What every system runs on: the runtime's virtual clock, latency table,
 * jitter rule and virtual CPU, so that only the algorithm differs.
 *
 * A baseline is made of `Box`es. A box is one single-threaded object in one
 * region with a disk: 1 ms of CPU per message and 2 ms per commit, with group
 * commit, exactly what the simulator charges a node of an elastic object.
 */
import { type Rand, seeded } from "@rt/core/clock.js";
import { VirtualCpu } from "@rt/core/cpu.js";
import { Latency, type Region } from "@rt/core/regions.js";
import { SimClock } from "@rt/core/sim.js";

export const REGIONS: Region[] = ["us-east", "us-west", "eu", "asia", "sa"];
export const CPU_MS = 1;
export const COMMIT_MS = 2;
/** How long a message into a partition takes to fail, for every system. */
export const PARTITION_TIMEOUT_MS = 1000;

export class World {
  readonly clock = new SimClock();
  readonly rand: Rand;
  readonly latency = new Latency();
  readonly cut = new Set<Region>();
  readonly boxes: Box[] = [];
  messages = 0;
  crossMessages = 0;

  constructor(seed: number) {
    this.rand = seeded(seed);
  }

  /** The delay of SimWorld: half the round trip, plus up to half of that. */
  delay(a: Region, b: Region) {
    const base = this.latency.oneWayMs(a, b);
    return base + this.rand() * 0.5 * Math.max(base, 0.5);
  }

  blocked(a: Region, b: Region) {
    return a !== b && (this.cut.has(a) || this.cut.has(b));
  }

  /** A call from a region to a box. Throws after a timeout if a partition is in the way. */
  async call<T>(from: Region, box: Box, fn: () => T | Promise<T>): Promise<T> {
    this.messages++;
    if (from !== box.region) this.crossMessages++;
    if (this.blocked(from, box.region)) return this.lost();
    await this.clock.sleep(this.delay(from, box.region));
    const res = await box.handle(fn);
    if (this.blocked(from, box.region)) return this.lost();
    await this.clock.sleep(this.delay(box.region, from));
    return res;
  }

  private async lost(): Promise<never> {
    await this.clock.sleep(PARTITION_TIMEOUT_MS);
    throw new Error("partition");
  }
}

export class Box {
  rows = 0;
  /** 0: one row per commit, however many callers share it. Else each caller writes its own rows. */
  rowsPerOp = 0;
  activeMs = 0;
  private busy = 0;
  private since = 0;
  private cpu: VirtualCpu;
  private writing: Promise<void> | null = null;
  private next: Promise<void> | null = null;

  constructor(
    readonly w: World,
    readonly region: Region,
  ) {
    this.cpu = new VirtualCpu(w.clock, 1000);
    w.boxes.push(this);
  }

  async handle<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this.busy++ === 0) this.since = this.w.clock.now();
    try {
      const ran = await this.cpu.run(CPU_MS, fn);
      if (!ran) throw new Error("overloaded");
      return await ran.value;
    } finally {
      if (--this.busy === 0) this.activeMs += this.w.clock.now() - this.since;
    }
  }

  /** Make what is in memory durable. Callers that arrive during a commit share the next one, which is one row. */
  commit(): Promise<void> {
    if (this.rowsPerOp) this.rows += this.rowsPerOp;
    if (this.next) return this.next;
    const run = async () => {
      if (!this.rowsPerOp) this.rows++;
      await this.w.clock.sleep(COMMIT_MS);
    };
    if (!this.writing) {
      this.writing = run().finally(() => (this.writing = null));
      return this.writing;
    }
    const before = this.writing;
    this.next = before.then(() => {
      this.next = null;
      this.writing = run().finally(() => (this.writing = null));
      return this.writing;
    });
    return this.next;
  }
}

/** What a run used, for the bill. */
export interface Usage {
  /** Messages to an object: Cloudflare bills each RPC call as a request. */
  messages: number;
  crossMessages: number;
  rows: number;
  /** Milliseconds in which an object was running or could not hibernate. */
  activeMs: number;
  /** Alarms that keep nodes alive: each is a row and a request. */
  alarms: number;
}

export interface Request {
  id: number;
  t: number;
  region: Region;
  key: string;
  /** Units held before the call. */
  est: number;
  /** Units the call really cost. */
  actual: number;
  /** The part of `actual` that is due even if the call is aborted at once. */
  input: number;
  /** How long the model call takes, in ms. */
  dur: number;
}

/** `refused` claims that the budget cannot cover the request. `error` only says that nobody could tell. */
export type Verdict = "ok" | "refused" | "error" | "aborted";

export interface Budget {
  key: string;
  units: number;
  /** Where most of its traffic comes from: a baseline's one object lives there. */
  home: Region;
  /** Each region's true share of the traffic in this run. */
  shares: Record<Region, number>;
  /** Mean cost per second of the whole budget. */
  unitsPerSec: number;
}

export interface System {
  readonly clock: SimClock;
  readonly cut: Set<Region>;
  start(budgets: Budget[]): Promise<void>;
  reserve(r: Request): Promise<Verdict>;
  /** The call is over: `actual` is known. Resolves when the system has taken note. */
  settle(r: Request): Promise<void>;
  usage(): Usage;
}

export const usageOf = (w: World): Usage => ({
  messages: w.messages,
  crossMessages: w.crossMessages,
  rows: w.boxes.reduce((s, b) => s + b.rows, 0),
  activeMs: w.boxes.reduce((s, b) => s + b.activeMs, 0),
  alarms: 0,
});
