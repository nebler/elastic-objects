/**
 * The platform: in each of three regions one process runs your program. A
 * process has a durable key-value store of its own and can send messages to
 * the other two. It can crash at any await; it then starts again with an empty
 * memory and the same store.
 */
import { REGIONS, RTT, type Region, World } from "@kit/world";

export interface Entry {
  value: any;
  /** Counts the writes to this key. A key that was never written has version 0 and value undefined. */
  version: number;
}

/** What your code can do in its region. After a crash nothing that the old process awaits ever returns. */
export interface Node<P = any> {
  readonly region: Region;
  /** All three. */
  readonly regions: readonly Region[];
  /** What the object was created with: the same in every region. */
  readonly params: P;
  /** Durable, and only for this region. Values are copied in and out. A read takes 0.1 ms, a write 2 ms. */
  readonly kv: {
    get(key: string): Promise<Entry>;
    /** Compare-and-set: writes only if the key is still at `version` (0: never written). Atomic for this one key. */
    cas(key: string, version: number, value: unknown): Promise<boolean>;
    put(key: string, value: unknown): Promise<void>;
    /** Keys that start with `prefix`, sorted. */
    list(prefix: string): Promise<string[]>;
  };
  /**
   * Send a message to another region (or your own) and wait for what its `message` handler returns.
   * Throws if there is no answer within `timeoutMs` (default 3000), or if the handler threw. The message may have been handled all the same.
   */
  send(to: Region, msg: any, timeoutMs?: number): Promise<any>;
  /** This machine's clock in ms. All clocks agree. */
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Seeded, 0 to 1. Do not use Math.random. */
  random(): number;
}

export interface CallContext {
  /** The same on every repeat of one call. Reads have none. A repeat always reaches the region that the first try was sent to. */
  key?: string;
  /** True: this key was never sent before. */
  first: boolean;
}

export interface Program {
  /** A caller in this region calls an operation. Throw to say "no answer now": the caller tries again with the same key. */
  call(op: string, args: any, ctx: CallContext): Promise<any>;
  /** A message from a region. What you return is the answer. */
  message?(from: Region, msg: any): Promise<any>;
  /** Runs when the process starts, and again after each crash. Calls and messages wait until it is done. Do not loop forever in here: start loops without awaiting them. */
  start?(): Promise<void>;
}
export type Make<P = any> = (node: Node<P>) => Program;

// ---- the simulator ----------------------------------------------------------

interface Timer { at: number; seq: number; fire: () => void }
class Clock {
  t = 0;
  private seq = 0;
  private heap: Timer[] = [];
  sleep(ms: number): Promise<void> {
    return new Promise((fire) => {
      const h = this.heap;
      h.push({ at: this.t + Math.max(0, ms), seq: this.seq++, fire });
      for (let i = h.length - 1; i > 0; ) {
        const p = (i - 1) >> 1;
        if (before(h[p]!, h[i]!)) break;
        [h[p], h[i]] = [h[i]!, h[p]!];
        i = p;
      }
    });
  }
  private pop(): Timer {
    const h = this.heap, top = h[0]!, last = h.pop()!;
    if (h.length) {
      h[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < h.length && before(h[l]!, h[m]!)) m = l;
        if (r < h.length && before(h[r]!, h[m]!)) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i]!, h[m]!];
        i = m;
      }
    }
    return top;
  }
  async runUntil(until: number) {
    for (;;) {
      await settle();
      const next = this.heap[0];
      if (!next || next.at > until) break;
      this.pop();
      this.t = next.at;
      next.fire();
    }
    this.t = Math.max(this.t, until);
  }
}
const before = (a: Timer, b: Timer) => a.at < b.at || (a.at === b.at && a.seq < b.seq);
let turns = 0;
const settle = () => new Promise<void>((r) => void (++turns % 1000 ? process.nextTick(r) : setImmediate(r)));
const seeded = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const never = new Promise<never>(() => {});

interface Life { alive: boolean; program: Program; ready: Promise<void>; kill: Set<(e: Error) => void> }

export class PlainWorld extends World {
  private clock = new Clock();
  private random: () => number;
  private disks = new Map<Region, Map<string, Entry>>(REGIONS.map((r) => [r, new Map()]));
  private lives = new Map<Region, Life>();

  constructor(private make: Make, private params: unknown, seed = 1) {
    super();
    this.random = seeded(seed);
    for (const r of REGIONS) this.boot(r);
  }

  now = () => this.clock.t;
  sleep = (ms: number) => this.clock.sleep(ms);
  rand = () => this.random();

  async run<T>(f: () => Promise<T>): Promise<T> {
    let out: { v: T } | { e: unknown } | undefined;
    f().then((v) => (out = { v }), (e) => (out = { e }));
    const end = this.clock.t + 3_600_000;
    while (!out && this.clock.t < end) await this.clock.runUntil(this.clock.t + 10);
    if (!out) throw new Error("the run did not end within an hour of virtual time");
    if ("e" in out) throw out.e;
    return out.v;
  }

  crash(region: Region, downMs: number) {
    const life = this.lives.get(region);
    if (!life) return;
    life.alive = false;
    this.lives.delete(region);
    for (const reject of life.kill) reject(new Error(`${region} crashed`));
    void this.clock.sleep(downMs).then(() => this.boot(region));
  }

  once(region: Region, op: string, args: unknown, o: { key?: string; first?: boolean } = {}) {
    const ctx: CallContext = { first: o.first === true, ...(o.key !== undefined && { key: o.key }) };
    return this.deadline(10_000, this.deliver(region, region, (p) => p.call(op, structuredClone(args), ctx)));
  }

  private async deadline<T>(ms: number, p: Promise<T>): Promise<T> {
    p.catch(() => {});
    return Promise.race([p, this.clock.sleep(ms).then(() => Promise.reject(new Error("no answer in time")))]);
  }

  private async deliver(from: Region, to: Region, f: (p: Program) => Promise<any>): Promise<any> {
    const one = from === to ? 1 : (RTT[`${from}|${to}`] ?? RTT[`${to}|${from}`])! / 2;
    const travel = () => this.clock.sleep(one * (1 + 0.5 * this.random()));
    const { lose, late } = this.faults;
    const lostRequest = this.random() < lose, lostReply = this.random() < lose, isLate = this.random() < late;
    await travel();
    if (isLate) await this.clock.sleep(200 + this.random() * 4800);
    if (lostRequest) throw new Error("no answer");
    const life = this.lives.get(to);
    if (!life) throw new Error(`no answer: ${to} is down`);
    const out = structuredClone(
      await new Promise((resolve, reject) => {
        life.kill.add(reject);
        void life.ready
          .then(() => (life.alive ? f(life.program) : never))
          .then(resolve, reject)
          .finally(() => life.kill.delete(reject));
      }),
    );
    await travel();
    if (lostReply) throw new Error("no answer");
    return out;
  }

  private boot(region: Region) {
    const life: Life = { alive: true, program: undefined as never, ready: Promise.resolve(), kill: new Set() };
    const mine = <T>(p: Promise<T>): Promise<T> => p.then((v) => (life.alive ? v : never), (e) => (life.alive ? Promise.reject(e) : never));
    const disk = this.disks.get(region)!;
    const read = (k: string): Entry => disk.get(k) ?? { value: undefined, version: 0 };
    /** Lands at a random moment of the 2 ms. A crash in between means that it landed or did not. */
    const write = async (land: () => boolean) => {
      const at = this.random() * 2;
      await mine(this.clock.sleep(at));
      const ok = land();
      await mine(this.clock.sleep(2 - at));
      return ok;
    };
    const set = (k: string, value: unknown) => (disk.set(k, { value, version: read(k).version + 1 }), true);
    const node: Node = {
      region,
      regions: REGIONS,
      params: structuredClone(this.params),
      kv: {
        get: async (k) => (await mine(this.clock.sleep(0.1)), structuredClone(read(k))),
        list: async (prefix) => (await mine(this.clock.sleep(0.1)), [...disk.keys()].filter((k) => k.startsWith(prefix)).sort()),
        put: async (k, value) => {
          const v = structuredClone(value);
          await write(() => set(k, v));
        },
        cas: (k, version, value) => {
          const v = structuredClone(value);
          return write(() => read(k).version === version && set(k, v));
        },
      },
      send: (to, msg, timeoutMs = 3000) => {
        if (!life.alive) return never;
        const m = structuredClone(msg);
        return mine(
          this.deadline(
            timeoutMs,
            this.deliver(region, to, async (p) => {
              if (!p.message) throw new Error("this program has no message handler");
              return p.message(region, m);
            }),
          ),
        );
      },
      now: this.now,
      sleep: (ms) => mine(this.clock.sleep(ms)),
      random: this.rand,
    };
    life.program = this.make(node);
    this.lives.set(region, life);
    life.ready = Promise.resolve(life.program.start?.());
    life.ready.catch(() => life.alive && this.crash(region, 1000)); // a start that fails is tried again
  }
}

/** Your object, created with `params`, running everywhere. */
export const world = async (make: Make, params: unknown, seed = 1): Promise<World> => new PlainWorld(make, params, seed);
