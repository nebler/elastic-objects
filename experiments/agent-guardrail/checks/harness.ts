/** Plays a scenario against one object, records what callers saw, and lets the judge look at that and nothing else. */
import type { Region, World } from "@kit/world";

export interface Event {
  op: string;
  region: Region;
  args: any;
  key?: string;
  start: number;
  /** When the answer came. Infinity: never, so the call may or may not have run. */
  end: number;
  /** undefined: unknown. */
  out: any;
  tries: number;
  /** Set for calls whose latency counts. */
  timed: boolean;
}

export type Kind = "rule" | "useless" | "shape";
export interface Problem { kind: Kind; rule: string; detail: string }

export class Harness {
  readonly events: Event[] = [];
  readonly problems: Problem[] = [];
  /** Repeats of an answered call that were answered differently. */
  changedAnswers = 0;
  repeats = 0;
  timed = false;
  private open = new Set<Promise<unknown>>();

  constructor(readonly w: World, readonly faulty: boolean) {}

  rand = () => this.w.rand();
  int = (lo: number, hi: number) => lo + Math.floor(this.rand() * (hi - lo + 1));
  pick = <T>(xs: readonly T[]): T => xs[Math.floor(this.rand() * xs.length)]!;
  region = () => this.pick(this.w.regions);
  sleep = (ms: number) => this.w.sleep(ms);
  bad(rule: string, detail: string) { this.problems.push({ kind: "rule", rule, detail }); }
  useless(rule: string, detail: string) { this.problems.push({ kind: "useless", rule, detail }); }
  shape(detail: string) { this.problems.push({ kind: "shape", rule: "answer shape", detail }); }

  /** A write: has a key, is repeated until answered, and sometimes comes again after it was answered. */
  async call(op: string, args: any, region: Region = this.region()): Promise<any> {
    const key = this.w.newKey();
    const e: Event = { op, region, args, key, start: this.w.now(), end: Infinity, out: undefined, tries: 0, timed: this.timed };
    this.events.push(e);
    try {
      e.out = await this.w.call(region, op, args, { key });
      e.end = this.w.now();
    } catch {
      return undefined;
    }
    if (typeof e.out !== "object" || e.out === null) this.shape(`${op} answered ${JSON.stringify(e.out)}`);
    if (this.rand() < 0.15) this.later(async () => {
      await this.sleep(50 + this.rand() * 3000);
      const again = await this.w.call(region, op, args, { key, again: true }).catch(() => undefined);
      if (again === undefined) return;
      this.repeats++;
      if (JSON.stringify(canon(again)) !== JSON.stringify(canon(e.out))) this.changedAnswers++;
    });
    return e.out;
  }

  /** A read: no key, repeated until answered. Each try is a new call, so `start` is that of the last one. */
  async read(op: string, args: any = {}, region: Region = this.region()): Promise<any> {
    for (let i = 0; i < 8; i++) {
      const start = this.w.now();
      try {
        const out = await this.w.once(region, op, args, {});
        this.events.push({ op, region, args, start, end: this.w.now(), out, tries: i + 1, timed: this.timed });
        if (typeof out !== "object" || out === null) this.shape(`${op} answered ${JSON.stringify(out)}`);
        return out;
      } catch {
        await this.sleep(300 + this.rand() * 700);
      }
    }
    return undefined;
  }

  /** Run in the background. `rest()` waits for it. */
  later(f: () => Promise<unknown>) {
    const p: Promise<unknown> = f().catch((e) => this.shape(String(e))).finally(() => this.open.delete(p));
    this.open.add(p);
  }
  async rest() {
    while (this.open.size) await Promise.all(this.open);
  }

  /** `n` callers at once, each doing `f` in turn with pauses. */
  async crowd(n: number, each: number, pause: number, f: (caller: number, i: number) => Promise<unknown>) {
    await Promise.all(Array.from({ length: n }, async (_, c) => {
      for (let i = 0; i < each; i++) {
        await this.sleep(this.rand() * 2 * pause);
        await f(c, i);
      }
    }));
  }

  /** Lost and late messages, and a crash of one region, while `f` runs. Without faults in this run: just `f`. */
  async storm(f: () => Promise<unknown>) {
    if (!this.faulty) return f();
    this.w.faults = { lose: 0.04, late: 0.03 };
    this.later(async () => {
      await this.sleep(300 + this.rand() * 2500);
      this.w.crash(this.region(), 200 + this.rand() * 1500);
    });
    await f();
  }

  /** The faults end, everybody finishes, and 15 s pass. */
  async calm() {
    await this.rest();
    this.w.faults = { lose: 0, late: 0 };
    await this.sleep(15_000);
  }

  of = (op: string) => this.events.filter((e) => e.op === op);
}

/** Orders of object keys, and of lists of names, mean nothing. */
export function canon(v: any): any {
  if (Array.isArray(v)) return v.map(canon).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}
export const same = (a: any, b: any) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export interface Task {
  name: string;
  params: any;
  /** Median latency allowed, per operation, in virtual ms. */
  limits: Record<string, number>;
  /** Operations that no design can both answer locally and get right. For these one place that decides is the right answer. */
  ordered: string[];
  /** Operations that need to be answered in the caller's region. */
  local: string[];
  play(h: Harness): Promise<void>;
}
