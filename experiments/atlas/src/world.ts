/**
 * What the hand-written rivals run on: the runtime's own virtual clock,
 * latency table, jitter rule and virtual CPU, so that only the design differs.
 * A `Box` is one single-threaded object with a disk. It costs what the
 * simulator charges a node of an elastic object: 1 ms of CPU per message
 * (0.05 ms for messages between a rival's own boxes, like gossip) and 2 ms per
 * commit, with group commit. Adapted from ../../allowance-bench/src/world.ts.
 */
import { type Rand, seeded } from "@rt/core/clock.js";
import { VirtualCpu } from "@rt/core/cpu.js";
import { Latency, type Region } from "@rt/core/regions.js";
import { SimClock } from "@rt/core/sim.js";

export const REGIONS = ["us-east", "eu", "asia"] as const;
export const HOME = "us-east";
export const COMMIT_MS = 2;
export const GOSSIP_CPU = 0.05;
/** Virtual time at which every run begins. Before it, objects are made. */
export const ZERO = 5000;
export const latency = new Latency({ regions: [...REGIONS] });

export type Answer = { ok: true; value: any } | { ok: false; why: string };
export interface Usage {
  /** Each is billed as a request. */
  messages: number;
  rows: number;
  /** Time in which an object ran or could not hibernate. */
  activeMs: number;
  /** Keep-alive alarms of an elastic object: a row and a request each. */
  alarms: number;
}
export interface System {
  readonly clock: SimClock;
  start(): Promise<void>;
  call(region: Region, method: string, args: any): Promise<Answer>;
  /** The settled state, in the shape that the workload's judge reads. */
  final(): Promise<any>;
  usage(): Usage;
}

export class Box {
  rows = 0;
  activeMs = 0;
  /** Has a timer, so it can never hibernate. */
  timer = false;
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

  async handle<T>(cpuMs: number, fn: () => T | Promise<T>): Promise<T> {
    if (this.busy++ === 0) this.since = this.w.clock.now();
    try {
      const ran = await this.cpu.run(cpuMs, fn);
      if (!ran) throw new Error("overloaded");
      return await ran.value;
    } finally {
      if (--this.busy === 0) this.activeMs += this.w.clock.now() - this.since;
    }
  }

  /** Callers that arrive during a commit share the next one, which is one row. */
  commit(): Promise<void> {
    if (this.next) return this.next;
    const run = async () => {
      this.rows++;
      await this.w.clock.sleep(COMMIT_MS);
    };
    if (!this.writing) return (this.writing = run().finally(() => (this.writing = null)));
    this.next = this.writing.then(() => {
      this.next = null;
      return (this.writing = run().finally(() => (this.writing = null)));
    });
    return this.next;
  }
}

export class World {
  readonly clock = new SimClock();
  readonly rand: Rand;
  readonly boxes: Box[] = [];
  messages = 0;

  constructor(
    seed: number,
    readonly cpuMs = 1,
  ) {
    this.rand = seeded(seed);
  }

  /** The delay rule of SimWorld: half the round trip, plus up to half of that. */
  delay(a: Region, b: Region) {
    const base = latency.oneWayMs(a, b);
    return base + this.rand() * 0.5 * Math.max(base, 0.5);
  }

  async send<T>(from: Region, box: Box, fn: () => T | Promise<T>, cpuMs = this.cpuMs): Promise<T> {
    this.messages++;
    await this.clock.sleep(this.delay(from, box.region));
    const res = await box.handle(cpuMs, fn);
    await this.clock.sleep(this.delay(box.region, from));
    return res;
  }

  usage(): Usage {
    const sum = (f: (b: Box) => number) => this.boxes.reduce((s, b) => s + f(b), 0);
    return { messages: this.messages, rows: sum((b) => b.rows), activeMs: sum((b) => (b.timer ? this.clock.now() : b.activeMs)), alarms: 0 };
  }
}

export const answer = async (f: Promise<unknown>): Promise<Answer> => {
  try {
    return { ok: true, value: await f };
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
};
