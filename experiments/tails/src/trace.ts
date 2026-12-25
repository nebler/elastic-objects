/**
 * Where does the time of one request go? Wraps methods of the runtime from
 * outside, so it also works on the unmodified runtime. Nothing here changes
 * what the simulation does.
 *
 * Each millisecond of a request is put in one phase:
 *  preGossip  its borrow waits until the leader has heard of refunds made here
 *  gather     the leader has too little and waits for other copies to give back
 *  travel     its borrow travels, or waits at the leader for anything else
 *  fwdGather  as `gather`, after the copy gave up and forwarded the call
 *  fwd        the rest of a forwarded call
 *  other      the caller's own hop, CPU, commit
 */
import { Copy } from "@rt/core/copy.js";
import { Leader } from "@rt/core/leader.js";
import { plain, type Dialect } from "@bench/elastic.js";
import type { Request, System } from "@bench/world.js";

type Span = [from: number, to: number];
export interface Story {
  id: number;
  region: string;
  units: number;
  t0: number;
  t1: number;
  /** One entry for each time it waited for a borrow. `joined`: the borrow had left already, sized without it. */
  waits: { span: Span; joined: boolean; got?: number; need: number }[];
  forward?: Span;
  gathers: Span[];
  phases: Record<Phase, number>;
}
export const PHASES = ["preGossip", "gather", "travel", "fwdGather", "fwd", "other"] as const;
export type Phase = (typeof PHASES)[number];

/** Like the benchmark's dialect, with the request's number in the arguments. The method ignores it. */
export const tagged: Dialect = { ...plain, reserve: (r) => ({ op: "reserve", args: { units: r.est, id: r.id } }) };

const overlap = (a: Span, b: Span) => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
const cover = (a: Span, bs: Span[]) => bs.reduce((s, b) => s + overlap(a, b), 0);

export class Tracer {
  readonly stories = new Map<number, Story>();
  readonly counts = { borrows: 0, borrowsNeeded: 0, gathers: 0, forwards: 0, giveBacks: 0, givenBack: 0 };
  /** By copy. */
  private pre = new Map<string, Span[]>();
  private gatherFor = new Map<string, Span[]>();
  private undo: (() => void)[] = [];
  private now = () => 0;

  watch(sys: System) {
    this.now = () => sys.clock.t;
    const inner = sys.reserve.bind(sys);
    (sys as any).reserve = async (r: Request) => {
      const s: Story = { id: r.id, region: r.region, units: r.est, t0: this.now(), t1: 0, waits: [], gathers: [], phases: Object.fromEntries(PHASES.map((p) => [p, 0])) as Story["phases"] };
      this.stories.set(r.id, s);
      const v = await inner(r);
      s.t1 = this.now();
      return v;
    };
  }

  private wrap(proto: any, name: string, make: (old: any) => any) {
    const old = proto[name];
    proto[name] = make(old);
    this.undo.push(() => (proto[name] = old));
  }
  private push(m: Map<string, Span[]>, k: string, s: Span) {
    m.set(k, [...(m.get(k) ?? []), s]);
  }

  install() {
    const T = this;
    let short: Story | null = null;
    for (const proto of [Copy.prototype, Leader.prototype] as any[]) {
      const own = Object.hasOwn(proto, "transact");
      const old = proto.transact;
      proto.transact = function (this: any, req: any, ...rest: any[]) {
        const out = old.call(this, req, ...rest);
        short = "pool" in out && req.args?.id !== undefined ? (T.stories.get(req.args.id) ?? null) : null;
        return out;
      };
      this.undo.push(() => (own ? (proto.transact = old) : delete proto.transact));
    }
    this.wrap(Copy.prototype, "refill", (old) => function (this: any, pool: string) {
      const s = short;
      short = null;
      const joined = !!this.borrowing?.pools.has(pool);
      const p = old.call(this, pool);
      if (s) {
        const share = this.desk(pool).share;
        const w = { span: [T.now(), Infinity] as Span, joined, need: s.units, got: undefined as number | undefined };
        s.waits.push(w);
        void p.then(() => ((w.span[1] = T.now()), (w.got = share.count)), () => {});
      }
      return p;
    });
    this.wrap(Copy.prototype, "borrowOnce", (old) => async function (this: any, pools: string[]) {
      const from = T.now();
      const late = pools.some((p) => this.desk(p).put > this.desk(p).issued);
      const send = this.send;
      let first = true;
      this.send = function (to: string, method: string, ...rest: any[]) {
        if (method === "borrow" && first) {
          first = false;
          T.counts.borrows++;
          if (Object.values(rest[0].need).some((n: any) => n > 0)) T.counts.borrowsNeeded++;
          if (late) T.push(T.pre, this.name, [from, T.now()]);
          delete this.send;
        }
        return send.call(this, to, method, ...rest);
      };
      try {
        return await old.call(this, pools);
      } finally {
        delete this.send;
      }
    });
    this.wrap(Copy.prototype, "forward", (old) => async function (this: any, req: any) {
      const s = T.stories.get(req.args?.id);
      const from = T.now();
      if (s) T.counts.forwards++;
      try {
        return await old.call(this, req);
      } finally {
        if (s) s.forward = [from, T.now()];
      }
    });
    this.wrap(Leader.prototype, "gather", (old) => async function (this: any, pool: string, need: number, except: string | null) {
      const s = short;
      short = null;
      const from = T.now();
      const out = await old.call(this, pool, need, except);
      const span: Span = [from, T.now()];
      if (span[1] > from) {
        T.counts.gathers++;
        if (except) T.push(T.gatherFor, except, span);
        else s?.gathers.push(span);
      }
      return out;
    });
    this.wrap(Copy.prototype, "excessShares", (old) => function (this: any, all: boolean) {
      const out = old.call(this, all);
      if (all) return out;
      const n = Object.values(out as Record<string, Span[]>).flat().reduce((a, [lo, hi]) => a + hi - lo, 0);
      if (n) T.counts.giveBacks++, (T.counts.givenBack += n);
      return out;
    });
    return this;
  }

  /** Undo the wrapping and work out the phases. */
  finish(copyOf: (region: string) => string[]): Story[] {
    for (const u of this.undo.reverse()) u();
    const all = [...this.stories.values()];
    for (const s of all) {
      const near = copyOf(s.region);
      const pre = near.flatMap((n) => this.pre.get(n) ?? []);
      const gat = near.flatMap((n) => this.gatherFor.get(n) ?? []);
      const p = s.phases;
      for (const w of s.waits) {
        const g = cover(w.span, pre);
        const h = cover(w.span, gat);
        p.preGossip += g;
        p.gather += h;
        p.travel += w.span[1] - w.span[0] - g - h;
      }
      if (s.forward) {
        p.fwdGather = cover(s.forward, s.gathers);
        p.fwd = s.forward[1] - s.forward[0] - p.fwdGather;
      } else p.gather += s.gathers.reduce((a, [x, y]) => a + y - x, 0); // served by the leader directly
      p.other = s.t1 - s.t0 - PHASES.slice(0, 5).reduce((a, k) => a + p[k], 0);
    }
    return all;
  }
}
