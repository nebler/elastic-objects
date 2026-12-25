/** Systems A, A+ (speculative), L (ledger), B, C and F. Each is the simplest version that a competent team would ship. */
import type { Region } from "@rt/core/regions.js";
import { Box, type Budget, REGIONS, type Request, type System, type Verdict, World, usageOf } from "./world.js";

abstract class Baseline extends World implements System {
  protected budgets = new Map<string, Budget>();
  async start(budgets: Budget[]) {
    for (const b of budgets) this.budgets.set(b.key, b);
  }
  abstract reserve(r: Request): Promise<Verdict>;
  abstract settle(r: Request): Promise<void>;
  usage() {
    return usageOf(this);
  }
  /** One box per (key, region), made on first use. */
  private made = new Map<string, Box>();
  protected box(key: string, region: Region) {
    const id = `${key}@${region}`;
    let b = this.made.get(id);
    if (!b) this.made.set(id, (b = new Box(this, region)));
    return b;
  }
  protected home(key: string) {
    return this.box(key, this.budgets.get(key)!.home);
  }
}

/** Settling is not on the user's path, so a caller can repeat it until it gets through. */
async function insist(w: World, f: () => Promise<unknown>) {
  for (let wait = 100; ; wait = Math.min(2000, wait * 2)) {
    try {
      await f();
      return;
    } catch {
      await w.clock.sleep(wait);
    }
  }
}

/** A. One object per budget, in the region with most of its traffic. Every request reserves there first. */
export class Central extends Baseline {
  protected left = new Map<string, number>();

  override async start(budgets: Budget[]) {
    await super.start(budgets);
    for (const b of budgets) {
      this.left.set(b.key, b.units);
      this.home(b.key).rows++; // creating it
    }
  }

  async reserve(r: Request): Promise<Verdict> {
    const box = this.home(r.key);
    try {
      return await this.call(r.region, box, async () => {
        const left = this.left.get(r.key)!;
        if (left < r.est) return "refused";
        this.left.set(r.key, left - r.est);
        await box.commit();
        return "ok";
      });
    } catch {
      return "error";
    }
  }

  settle(r: Request) {
    return this.give(r, r.est - r.actual);
  }

  /** The balance may go below zero: a call that cost more than its hold has already been made. */
  protected give(r: Request, n: number) {
    if (n === 0) return Promise.resolve();
    const box = this.home(r.key);
    // One try is one application here: a lost reply cannot repeat it, because of the id (kept with the balance).
    let done = false;
    return insist(this, () =>
      this.call(r.region, box, async () => {
        if (!done) this.left.set(r.key, this.left.get(r.key)! + n);
        done = true;
        await box.commit();
      }),
    );
  }
}

/**
 * L. A central transactional ledger, after TigerBeetle's two-phase transfers,
 * Tollgate and Convex's AI budget: the balance never goes below zero, each
 * hold is a record with a stable id, and it is posted once. A reservation and
 * a settlement each write two rows (the account and the transfer), which no
 * other caller can share. It sits in one region, like A; a quorum across
 * regions would add a round trip to the second nearest region to each commit.
 */
export class Ledger extends Central {
  private holds = new Map<number, { est: number; posted: boolean }>();

  override async start(budgets: Budget[]) {
    await super.start(budgets);
    for (const b of budgets) this.home(b.key).rowsPerOp = 2;
  }

  override async reserve(r: Request): Promise<Verdict> {
    const box = this.home(r.key);
    const once = () =>
      this.call(r.region, box, async (): Promise<Verdict> => {
        if (this.holds.has(r.id)) return "ok"; // a repeat
        const left = this.left.get(r.key)!;
        if (left < r.est) return "refused";
        this.left.set(r.key, left - r.est);
        this.holds.set(r.id, { est: r.est, posted: false });
        await box.commit();
        return "ok";
      });
    try {
      return await once();
    } catch {
      return "error";
    }
  }

  override settle(r: Request) {
    const box = this.home(r.key);
    return insist(this, () =>
      this.call(r.region, box, async () => {
        const h = this.holds.get(r.id);
        if (!h || h.posted) return;
        h.posted = true;
        this.left.set(r.key, this.left.get(r.key)! + h.est - r.actual);
        await box.commit();
      }),
    );
  }
}

/**
 * A+. The same object, but the model call starts at once and the check runs
 * beside it. A refusal aborts the call; its input is assumed to be billed.
 * After a refusal the region checks first, until a check succeeds again.
 */
export class Speculative extends Central {
  private wary = new Set<string>();

  override async reserve(r: Request): Promise<Verdict> {
    const id = `${r.key}@${r.region}`;
    const first = this.wary.has(id);
    const check = super.reserve(r).then((v) => {
      if (v === "ok") this.wary.delete(id);
      else this.wary.add(id);
      return v;
    });
    if (first) return check;
    this.checks.set(r.id, check);
    return "ok";
  }

  private checks = new Map<number, Promise<Verdict>>();

  /** The verdict of the check that ran beside the call. */
  async late(r: Request): Promise<Verdict> {
    const v = await (this.checks.get(r.id) ?? Promise.resolve("ok" as const));
    this.checks.delete(r.id);
    if (v === "ok") return "ok";
    await this.give(r, -r.input);
    return "aborted";
  }
}

/**
 * B. Check, then record. A region admits while its cached total is below the
 * budget, and adds the real cost at the center when the call is over. The
 * cache is refreshed by every recording, and in the background after `ttlMs`.
 */
export class CheckThenRecord extends Baseline {
  private spent = new Map<string, number>();
  private cache = new Map<string, { spent: number; at: number; busy: boolean }>();

  constructor(
    seed: number,
    private ttlMs = 5000,
  ) {
    super(seed);
  }

  private read(key: string, region: Region, add = 0) {
    const box = this.home(key);
    return this.call(region, box, async () => {
      const now = (this.spent.get(key) ?? 0) + add;
      if (add) {
        this.spent.set(key, now);
        await box.commit();
      }
      return now;
    });
  }

  async reserve(r: Request): Promise<Verdict> {
    const id = `${r.key}@${r.region}`;
    try {
      return await this.call(r.region, this.box(`cache:${r.key}`, r.region), async () => {
        let c = this.cache.get(id);
        if (!c) {
          const spent = await this.read(r.key, r.region);
          this.cache.set(id, (c = this.cache.get(id) ?? { spent, at: this.clock.now(), busy: false }));
        } else if (this.clock.now() - c.at > this.ttlMs && !c.busy) {
          const old = c;
          old.busy = true;
          void this.read(r.key, r.region)
            .then((spent) => ((old.spent = Math.max(old.spent, spent)), (old.at = this.clock.now())), () => {})
            .finally(() => (old.busy = false));
        }
        return c.spent < this.budgets.get(r.key)!.units ? "ok" : "refused";
      });
    } catch {
      return "error";
    }
  }

  async settle(r: Request) {
    let done = false;
    await insist(this, async () => {
      const spent = await this.read(r.key, r.region, done ? 0 : r.actual);
      done = true;
      const c = this.cache.get(`${r.key}@${r.region}`);
      if (c) [c.spent, c.at] = [Math.max(c.spent, spent), this.clock.now()];
    });
  }
}

/** C. Each region gets its part of the budget at the start, and nothing moves afterwards. */
export class StaticSplit extends Baseline {
  private left = new Map<string, number>();

  constructor(
    seed: number,
    /** "oracle": by the traffic this run will really have. "equal": a fifth each. Or fixed weights, such as last week's. */
    private split: "oracle" | "equal" | Record<Region, number> = "oracle",
  ) {
    super(seed);
  }

  override async start(budgets: Budget[]) {
    await super.start(budgets);
    for (const b of budgets) {
      const split = this.split;
      const weight = (r: Region) => (split === "equal" ? 1 / REGIONS.length : split === "oracle" ? (b.shares[r] ?? 0) : (split[r] ?? 0));
      const regions = REGIONS.filter((r) => weight(r) > 0);
      const parts = regions.map((r) => Math.floor(b.units * weight(r)));
      parts[0]! += b.units - parts.reduce((x, y) => x + y, 0);
      regions.forEach((r, i) => {
        this.left.set(`${b.key}@${r}`, parts[i]!);
        this.box(b.key, r).rows++;
      });
    }
  }

  async reserve(r: Request): Promise<Verdict> {
    const id = `${r.key}@${r.region}`;
    const box = this.box(r.key, r.region);
    try {
      return await this.call(r.region, box, async () => {
        const left = this.left.get(id) ?? 0;
        if (left < r.est) return "refused";
        this.left.set(id, left - r.est);
        await box.commit();
        return "ok";
      });
    } catch {
      return "error";
    }
  }

  settle(r: Request) {
    const id = `${r.key}@${r.region}`;
    const box = this.box(r.key, r.region);
    if (r.est === r.actual) return Promise.resolve();
    let done = false;
    return insist(this, () =>
      this.call(r.region, box, async () => {
        if (!done) this.left.set(id, this.left.get(id)! + r.est - r.actual);
        done = true;
        await box.commit();
      }),
    );
  }
}

/**
 * F. Local counters in front of a central one, synchronised every `syncMs`
 * (Kong's `sync_rate`, Envoy's quota reports). A region admits while the last
 * known total plus its own unreported holds stay within the budget.
 */
export class LocalCounters extends Baseline {
  private spent = new Map<string, number>();
  private local = new Map<string, { total: number; fresh: number; armed: boolean; known: boolean }>();

  constructor(
    seed: number,
    private syncMs = 1000,
  ) {
    super(seed);
  }

  private at(r: Request) {
    const id = `${r.key}@${r.region}`;
    let c = this.local.get(id);
    if (!c) this.local.set(id, (c = { total: 0, fresh: 0, armed: false, known: false }));
    return c;
  }

  private async sync(r: Request) {
    const c = this.at(r);
    const box = this.home(r.key);
    const add = c.fresh;
    c.fresh = 0;
    c.total += add; // still counted here while the message travels
    let applied = false;
    try {
      c.total =
        (await this.call(r.region, box, async () => {
          const now = (this.spent.get(r.key) ?? 0) + add;
          this.spent.set(r.key, now);
          applied = true;
          if (add) await box.commit();
          return now;
        })) ;
      c.known = true;
    } catch {
      if (!applied) (c.total -= add), (c.fresh += add);
    }
  }

  private arm(r: Request) {
    const c = this.at(r);
    if (c.armed) return;
    c.armed = true;
    this.clock.after(this.syncMs, () => {
      void this.sync(r).then(() => {
        c.armed = false;
        if (c.fresh) this.arm(r);
      });
    });
  }

  async reserve(r: Request): Promise<Verdict> {
    const c = this.at(r);
    try {
      return await this.call(r.region, this.box(`local:${r.key}`, r.region), async () => {
        if (!c.known) await this.sync(r);
        this.arm(r);
        if (c.total + c.fresh + r.est > this.budgets.get(r.key)!.units) return "refused";
        c.fresh += r.est;
        return "ok";
      });
    } catch {
      return "error";
    }
  }

  async settle(r: Request) {
    if (r.actual === r.est) return;
    await insist(this, () =>
      this.call(r.region, this.box(`local:${r.key}`, r.region), () => {
        this.at(r).fresh += r.actual - r.est;
        this.arm(r);
      }),
    );
  }
}
