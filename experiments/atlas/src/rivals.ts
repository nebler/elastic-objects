/**
 * The rivals. `Central` is one object that does everything. The others are the
 * simplest standard design for a kind of workload, and each is told what it
 * would have to be configured with in life: how many objects a region needs at
 * its peak (`k`), and the release schedule.
 */
import type { Region } from "@rt/core/regions.js";
import { type Answer, Box, GOSSIP_CPU, HOME, REGIONS, type System, World, ZERO, answer } from "./world.js";

/** The rules of a workload in plain code. `write` says whether the answer must wait for the disk. */
export interface Logic {
  apply(method: string, args: any, now: number): { value: any; write: boolean };
  final(): any;
}

export class Central extends World implements System {
  private box = new Box(this, HOME);
  constructor(
    seed: number,
    private logic: Logic,
    cpuMs = 1,
  ) {
    super(seed, cpuMs);
  }
  async start() {}
  call(region: Region, m: string, a: any): Promise<Answer> {
    return answer(
      this.send(region, this.box, async () => {
        const out = this.logic.apply(m, a, this.clock.now());
        if (out.write) await this.box.commit();
        return out.value;
      }),
    );
  }
  async final() {
    return this.logic.final();
  }
}

const every = (w: World, ms: number, f: () => void) => {
  const go = () => {
    f();
    w.clock.after(ms, go);
  };
  w.clock.after(ms, go);
};
abstract class Regional<S> extends World implements System {
  protected shards: { box: Box; region: Region; s: S }[] = [];
  protected make(k: number, s: (i: number, region: Region) => S) {
    let i = 0;
    for (const region of REGIONS) for (let j = 0; j < k; j++) this.shards.push({ box: new Box(this, region), region, s: s(i++, region) });
  }
  protected near(region: Region) {
    const here = this.shards.filter((x) => x.region === region);
    return here[Math.floor(this.rand() * here.length)]!;
  }
  async start() {}
  abstract call(region: Region, m: string, a: any): Promise<Answer>;
  abstract final(): Promise<any>;
}

/** One central writer. Reads come from a small cache in each region that is refreshed when it is older than `ttl`. */
export class CachedReads extends Regional<{ value: any; at: number; asking: Promise<void> | null }> {
  private box = new Box(this, HOME);
  constructor(
    seed: number,
    private logic: Logic,
    private reads: string,
    k: number,
    private ttl = 500,
  ) {
    super(seed);
    this.make(k, () => ({ value: null, at: -Infinity, asking: null }));
  }
  private ask(region: Region, m: string, a: any) {
    return this.send(region, this.box, async () => {
      const out = this.logic.apply(m, a, this.clock.now());
      if (out.write) await this.box.commit();
      return out.value;
    });
  }
  call(region: Region, m: string, a: any) {
    if (m !== this.reads) return answer(this.ask(region, m, a));
    const { box, s } = this.near(region);
    return answer(
      this.send(region, box, async () => {
        const age = this.clock.now() - s.at;
        if (age > this.ttl) {
          s.asking ??= this.ask(region, m, a).then((v) => void ([s.value, s.at] = [v, this.clock.now()]), () => {}).finally(() => (s.asking = null));
          if (age > 2 * this.ttl) await s.asking; // nobody has asked for a while
        }
        return s.value;
      }),
    );
  }
  async final() {
    return this.logic.final();
  }
}

/** What a workload brings to `Rollup`: state that a region changes alone, and that a hub adds up. */
export interface Part {
  /** On the region's object. `write`: something for the next report. */
  apply(m: string, a: any, now: number): { value: any; write: boolean };
  /** What changed since the last report. */
  report(now: number): any;
  /** The hub's answer. */
  hear(view: any): void;
}
export interface Hub {
  add(from: number, report: any): void;
  view(now: number): any;
  final(): any;
}
/** Static shards: every region has its own object(s), which report to a hub twice a second and hear the total. */
export class Rollup extends Regional<{ part: Part; dirty: boolean; used: boolean; id: number; synced: number }> {
  private box = new Box(this, HOME);
  constructor(
    seed: number,
    private hub: Hub,
    part: () => Part,
    k: number,
    ms = 500,
  ) {
    super(seed);
    this.make(k, (id) => ({ part: part(), dirty: false, used: false, id, synced: 0 }));
    for (const x of this.shards) {
      x.box.timer = true;
      every(this, ms, () => {
        // Idle: once a second, like the runtime's heartbeat.
        if (x.s.dirty || x.s.used || this.clock.t - x.s.synced >= 1000) void this.sync(x);
      });
    }
  }
  private async sync(x: (typeof this.shards)[number]) {
    const { s } = x;
    const [r, wrote] = [s.part.report(this.clock.now()), s.dirty];
    s.dirty = s.used = false;
    s.synced = this.clock.t;
    // Messages are not lost in these runs, so there is no resend here. A real one needs it.
    const view = await this.send(
      x.region,
      this.box,
      async () => {
        if (wrote) {
          this.hub.add(s.id, r);
          await this.box.commit();
        }
        return this.hub.view(this.clock.now());
      },
      GOSSIP_CPU,
    );
    s.part.hear(view);
  }
  call(region: Region, m: string, a: any) {
    const { box, s } = this.near(region);
    return answer(
      this.send(region, box, async () => {
        const out = s.part.apply(m, a, this.clock.now());
        s.used = true;
        if (out.write) {
          s.dirty = true;
          await box.commit();
        }
        return out.value;
      }),
    );
  }
  async final() {
    await Promise.all(this.shards.map((x) => this.sync(x)));
    await this.clock.sleep(1000);
    return this.hub.final();
  }
}

/**
 * A budget that is released bit by bit. Once a second a controller gives each
 * regional object its part of the new release, by the demand that it saw a
 * second ago. This is how pacing and distributed rate limits are usually done.
 */
export class Controller extends Regional<{ units: number; demand: number; lid: number }> {
  private pool = 0;
  private share: number[];
  private box = new Box(this, HOME);
  constructor(
    seed: number,
    private o: {
      k: number;
      perSec: number;
      total: number;
      /** true: a bucket. Unused units go when the bucket is full. false: they go back to the controller. */
      lid: boolean;
      durable: boolean;
      cost: (m: string, a: any) => number | null;
      reply: (ok: boolean) => any;
      largest: number;
    },
  ) {
    super(seed);
    this.make(o.k, () => ({ units: 0, demand: 0, lid: 0 }));
    this.share = this.shards.map(() => 1 / this.shards.length);
    this.box.timer = true;
    let left = o.total;
    this.clock.after(ZERO - 1, () => {
      const tick = () => {
        const n = Math.min(o.perSec, left);
        left -= n;
        this.pool += n;
        void this.spread();
        this.clock.after(1000, tick);
      };
      tick();
    });
  }
  private async spread() {
    const give = this.pool;
    this.pool = 0;
    const back = await Promise.all(
      this.shards.map((x, i) =>
        this.send(
          HOME,
          x.box,
          () => {
            const { s } = x;
            const n = give * this.share[i]!;
            s.units += n;
            const demand = s.demand;
            s.demand = 0;
            const keep = this.o.lid ? this.o.perSec * this.share[i]! : Math.max(n, this.o.largest);
            const over = Math.max(0, s.units - Math.max(keep, 1));
            s.units -= over;
            return { demand, over };
          },
          GOSSIP_CPU,
        ),
      ),
    );
    if (this.o.durable) await this.box.commit();
    if (!this.o.lid) this.pool += back.reduce((n, b) => n + b.over, 0);
    // A little for everybody, so that a quiet region can start.
    const total = back.reduce((n, b) => n + b.demand, 0);
    if (total > 0) this.share = back.map((b) => 0.9 * (b.demand / total) + 0.1 / back.length);
  }
  call(region: Region, m: string, a: any) {
    const { box, s } = this.near(region);
    return answer(
      this.send(region, box, async () => {
        const n = this.o.cost(m, a);
        if (n === null) return { unspent: s.units };
        s.demand += n;
        if (s.units < n) return this.o.reply(false);
        s.units -= n;
        if (this.o.durable) await box.commit();
        return this.o.reply(true);
      }),
    );
  }
  async final() {
    return null;
  }
}

/** Stock cut into equal parts, one per regional object. Who finds none asks the next nearest object that may have some. */
export class Spill extends Regional<Logic & { empty: boolean }> {
  constructor(
    seed: number,
    k: number,
    part: (i: number, n: number) => Logic,
    private o: { takes: string; soldOut: (value: any) => boolean; /** Which object has this item. */ homeOf: (a: any) => number },
  ) {
    super(seed);
    const n = k * REGIONS.length;
    this.make(k, (i) => Object.assign(part(i, n), { empty: false }));
  }
  private at(region: Region, x: (typeof this.shards)[number], m: string, a: any) {
    return this.send(region, x.box, async () => {
      const out = x.s.apply(m, a, this.clock.now());
      if (out.write) await x.box.commit();
      return out.value;
    });
  }
  call(region: Region, m: string, a: any) {
    return answer(
      (async () => {
        if (m !== this.o.takes) return this.at(region, this.shards[this.o.homeOf(a)]!, m, a);
        const first = this.near(region);
        // The routers remember who is empty: stock never comes back here.
        const order = [first, ...this.shards.filter((x) => x !== first).sort((x, y) => this.rtt(region, x.region) - this.rtt(region, y.region))];
        const some = order.filter((x) => !x.s.empty);
        for (const x of some) {
          const v = await this.at(region, x, m, a);
          if (!this.o.soldOut(v)) return v;
          x.s.empty = true;
        }
        return some.length ? this.soldOutValue : this.at(region, first, m, a);
      })(),
    );
  }
  soldOutValue: any = { item: null };
  private rtt(a: Region, b: Region) {
    return a === b ? 0 : this.delay(a, b);
  }
  async final() {
    return this.shards.map((x) => x.s.final());
  }
}

/** Objects by hash of a key, all in one region, each with an equal part of the stock. */
export class Hashed extends World implements System {
  private parts: { box: Box; logic: Logic }[];
  constructor(
    seed: number,
    k: number,
    part: (i: number, n: number) => Logic,
    private key: (a: any) => string | undefined,
  ) {
    super(seed);
    this.parts = Array.from({ length: k }, (_, i) => ({ box: new Box(this, HOME), logic: part(i, k) }));
  }
  async start() {}
  call(region: Region, m: string, a: any) {
    const key = this.key(a);
    let h = 7;
    for (const c of key ?? "") h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const { box, logic } = this.parts[key === undefined ? Math.floor(this.rand() * this.parts.length) : (h ^ (h >>> 13)) % this.parts.length]!;
    return answer(
      this.send(region, box, async () => {
        const out = logic.apply(m, a, this.clock.now());
        if (out.write) await box.commit();
        return out.value;
      }),
    );
  }
  async final() {
    return this.parts.map((p) => p.logic.final());
  }
}

/**
 * One central balance. While it is far from empty, a region accepts debits by
 * itself, writes them to its own disk and reports them twice a second. Near
 * empty, it asks the center first. `safety` is the money that all regions
 * together could spend before they hear from the center.
 */
export class Outbox extends Regional<{ balance: number; unsent: Record<string, number>; sent: number }> {
  private box = new Box(this, HOME);
  private balance: number;
  private usage_: Record<string, number> = {};
  private payments = new Set<string>();
  constructor(
    seed: number,
    private o: { k: number; start: number; safety: number },
  ) {
    super(seed);
    this.balance = o.start;
    this.make(o.k, () => ({ balance: o.start, unsent: {}, sent: 0 }));
    for (const x of this.shards) {
      x.box.timer = true;
      every(this, 500, () => void this.sync(x));
    }
  }
  private book(u: Record<string, number>) {
    for (const [f, c] of Object.entries(u)) {
      this.usage_[f] = (this.usage_[f] ?? 0) + c;
      this.balance -= c;
    }
  }
  private async sync(x: (typeof this.shards)[number]) {
    const u = x.s.unsent;
    x.s.unsent = {};
    const n = Object.values(u).reduce((a, b) => a + b, 0);
    x.s.sent += n;
    const b = await this.send(
      x.region,
      this.box,
      () => {
        this.book(u);
        return n ? this.box.commit().then(() => this.balance) : this.balance;
      },
      GOSSIP_CPU,
    ).catch(() => null);
    x.s.sent -= n;
    if (b === null) {
      // The center was too busy to take it, so it did not count. Next time.
      for (const [f, c] of Object.entries(u)) x.s.unsent[f] = (x.s.unsent[f] ?? 0) + c;
      return;
    }
    x.s.balance = b;
  }
  call(region: Region, m: string, a: any) {
    if (m === "topUp")
      return answer(
        this.send(region, this.box, async () => {
          if (this.payments.has(a.payment)) return;
          this.payments.add(a.payment);
          this.balance += a.cents;
          await this.box.commit();
        }),
      );
    const { box, s } = this.near(region);
    return answer(
      this.send(region, box, async () => {
        const left = s.balance - s.sent - Object.values(s.unsent).reduce((x, y) => x + y, 0);
        if (m === "balance") return { cents: left };
        if (left > this.o.safety) {
          s.unsent[a.feature] = (s.unsent[a.feature] ?? 0) + a.cents;
          await box.commit();
          return { ok: true };
        }
        if (left < a.cents) return { ok: false };
        return this.send(region, this.box, async () => {
          if (this.balance < a.cents) return { ok: false };
          this.book({ [a.feature]: a.cents });
          await this.box.commit();
          return { ok: true };
        });
      }),
    );
  }
  async final() {
    await Promise.all(this.shards.map((x) => this.sync(x)));
    return { left: this.balance, used: Object.values(this.usage_).reduce((a, b) => a + b, 0) };
  }
}
