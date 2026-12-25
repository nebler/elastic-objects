/**
 * D. ThrottleKit (commit in fetch.sh), run as a library and not patched: one
 * limiter per region, and one center per budget. We give it the virtual clock,
 * and put its own in-memory center behind the same network and disk as the
 * other systems. The window is the life of the budget, so it never rolls.
 *
 * It has three ways to run here:
 *  - "federate": its cross-region engine as shipped. It overspends under
 *    concurrency, because every caller that waits for a lease adds the whole
 *    lease to the local balance (tests/throttlekit.test.ts).
 *  - "queued": the same engine, asked one request at a time per region. Then
 *    nobody shares a lease, and its bound holds.
 *  - "twotier": `twoTier({ mode: "leased", windowCoupled })`, its main leasing
 *    path, which credits a lease once. This is D in the results. Its center
 *    refuses a lease that is larger than what is left, so the last lease of a
 *    budget cannot be spent.
 *
 * A region's credits are in memory only: a crash loses them (safe, but the
 * money is stranded). `durable` adds a commit in the region to every request,
 * so that D and E promise the same and differ only in what moves the units.
 *
 * `strictTail` composes two parts of its API as a careful user would: when
 * the leased limiter says no, ask its strict limiter (same store, same key)
 * for exactly the units of this request. With `durable` this is D+, the
 * strongest correct version that we could make without changing the library.
 *
 * Its API has no way to give units back within a window. With `refunds: false`
 * a hold that was too large stays spent. With `refunds: true` the harness adds
 * what a user would add: the difference goes into a purse beside the limiter,
 * in the same region, and is spent before the limiter is asked.
 */
import { fixedWindow } from "@tk/algorithms/fixed-window";
import type { Limiter, Store } from "@tk/core/types";
import { TestCoordinator } from "@tk/federation/test-coordinator";
import type { GlobalCoordinator } from "@tk/federation/types";
import { federate } from "@tk/federation/window-coupled";
import { rateLimit } from "@tk/core/limiter";
import { MemoryStore } from "@tk/stores/memory";
import { twoTier } from "@tk/twotier/index";
import type { Region } from "@rt/core/regions.js";
import { Box, type Budget, type Request, type System, type Verdict, World, usageOf } from "./world.js";

const FOREVER = 1e12;

export type Mode = "federate" | "queued" | "twotier";

interface Office {
  box: Box;
  engine: Limiter;
  strict: Limiter | null;
  purse: number;
  /** The coordinator threw since the last grant: a denial is then no proof that the budget is empty. */
  dark: boolean;
  /** Tail of the queue in "queued" mode. */
  last: Promise<unknown>;
}

export class Leased extends World implements System {
  private budgets = new Map<string, Budget>();
  private centers = new Map<string, { box: Box; coordinator: TestCoordinator; store: MemoryStore }>();
  private offices = new Map<string, Office>();

  private readonly mode: Mode;
  private readonly refunds: boolean;
  /** Lease size, in seconds of the region's mean spending. The library needs a fixed number; its default is 16 units. */
  private readonly batchSec: number;
  /** Fetch the next lease when less than this many seconds of spending are left (twotier only). */
  private readonly lowSec: number;
  private readonly durable: boolean;
  private readonly strictTail: boolean;

  constructor(seed: number, opts: { mode?: Mode; refunds?: boolean; batchSec?: number; lowSec?: number; durable?: boolean; strictTail?: boolean } = {}) {
    super(seed);
    this.mode = opts.mode ?? "twotier";
    this.refunds = opts.refunds ?? true;
    this.batchSec = opts.batchSec ?? 5;
    this.lowSec = opts.lowSec ?? 2;
    this.durable = opts.durable ?? false;
    this.strictTail = opts.strictTail ?? false;
  }

  async start(budgets: Budget[]) {
    for (const b of budgets) {
      this.budgets.set(b.key, b);
      const box = new Box(this, b.home);
      box.rows++;
      this.centers.set(b.key, { box, coordinator: new TestCoordinator({ budgetPerWindow: b.units, windowMs: FOREVER }), store: new MemoryStore({ clock: this.clock, sweepIntervalMs: 0 }) });
    }
  }

  private office(key: string, region: Region): Office {
    const id = `${key}@${region}`;
    const had = this.offices.get(id);
    if (had) return had;
    const b = this.budgets.get(key)!;
    const center = this.centers.get(key)!;
    const o: Office = { box: new Box(this, region), engine: null as never, strict: null, purse: 0, dark: false, last: Promise.resolve() };
    const reach = async <T>(f: () => Promise<T>): Promise<T> => {
      try {
        const v = await this.call(region, center.box, async () => {
          const got = await f();
          await center.box.commit();
          return got;
        });
        o.dark = false;
        return v;
      } catch (e) {
        o.dark = true;
        throw e;
      }
    };
    const coordinator: GlobalCoordinator = {
      lease: (k, tokens, expiresAt) => reach(() => center.coordinator.lease(k, tokens, expiresAt)),
      reconcile: (k, leftover, windowStart) => reach(() => center.coordinator.reconcile(k, leftover, windowStart)),
    };
    const perSec = b.unitsPerSec * (b.shares[region] ?? 0);
    const batch = Math.max(16, Math.ceil(perSec * this.batchSec));
    const lowWater = Math.ceil(perSec * this.lowSec);
    const strategy = fixedWindow({ limit: b.units, windowMs: FOREVER });
    const store: Store = { apply: (k, f) => reach(() => center.store.apply(k, f)), reset: (k) => center.store.reset(k) };
    o.engine =
      this.mode === "twotier"
        ? twoTier({ strategy, l2: store, mode: "leased", lease: { batch, lowWater, windowCoupled: true }, clock: this.clock })
        : federate({ strategy, coordinator, region, batch, clock: this.clock });
    if (this.strictTail) o.strict = rateLimit({ strategy, store, clock: this.clock });
    this.offices.set(id, o);
    return o;
  }

  private async check(o: Office, key: string, units: number) {
    if (this.mode !== "queued") {
      const d = await o.engine.check(key, units);
      return d.allowed || !o.strict ? d : o.strict.check(key, units);
    }
    const mine = o.last.then(() => o.engine.check(key, units));
    o.last = mine.catch(() => {});
    return mine;
  }

  async reserve(r: Request): Promise<Verdict> {
    const o = this.office(r.key, r.region);
    const pay = async (): Promise<Verdict> => {
      if (this.durable) await o.box.commit();
      return "ok";
    };
    try {
      return await this.call(r.region, o.box, async () => {
        if (o.purse >= r.est) {
          o.purse -= r.est;
          return pay();
        }
        const d = await this.check(o, r.key, r.est);
        if (d.allowed) return pay();
        if (o.purse >= r.est) {
          o.purse -= r.est; // a refund came in meanwhile
          return pay();
        }
        return o.dark ? "error" : "refused";
      });
    } catch {
      return "error"; // twoTier passes on what its store throws
    }
  }

  async settle(r: Request) {
    const o = this.office(r.key, r.region);
    if (r.actual === r.est || (r.actual < r.est && !this.refunds)) return;
    await this.call(r.region, o.box, async () => {
      if (r.actual < r.est) o.purse += r.est - r.actual;
      else {
        const more = r.actual - r.est;
        const own = Math.min(more, o.purse);
        o.purse -= own;
        if (more > own) await this.check(o, r.key, more - own); // denied: overspent, and nobody keeps the debt
      }
      if (this.durable) await o.box.commit();
    }).catch(() => {});
  }

  usage() {
    return usageOf(this);
  }
}
