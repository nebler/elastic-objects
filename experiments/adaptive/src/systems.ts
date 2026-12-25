/**
 * The systems. All elastic ones run on the runtime that `@rt` names: with the patch, `policy: "fixed"` is today's
 * behaviour (tests/same.mjs checks that), so one process can compare them.
 */
import { Central, Speculative } from "../../allowance-bench/src/baselines.js";
import { ElasticSystem } from "../../allowance-bench/src/elastic.js";
import type { Budget, Request, Verdict } from "../../allowance-bench/src/world.js";
import type { Late } from "./drive.js";

type Any = any;

/** An elastic budget whose callers say what nobody waits for: `waits: false`. */
export class Elastic extends ElasticSystem implements Late {
  private homes = new Map<string, Budget["home"]>();
  constructor(
    seed: number,
    config: Record<string, unknown>,
    /** The settlement, and a check that runs beside the call, are marked `waits: false`. */
    protected readonly hints = false,
  ) {
    super(seed, { home: "nearest", config: config as Any });
  }

  override async start(budgets: Budget[]) {
    for (const b of budgets) this.homes.set(b.key, b.home);
    await super.start(budgets);
  }

  protected ask(r: Request, op: string, args: unknown, waits: boolean): Promise<Any> {
    const cloud: Any = this.clouds.get(this.homes.get(r.key)!);
    return cloud.routers[r.region].get(r.key).call(r.region, op, args, this.hints && !waits ? { waits: false } : {});
  }

  protected async check(r: Request, waits: boolean): Promise<Verdict> {
    const out = await this.ask(r, "reserve", { units: r.est }, waits);
    return !out.ok ? "error" : out.value === true ? "ok" : "refused";
  }

  override reserve(r: Request): Promise<Verdict> {
    return this.check(r, true);
  }

  override settle(r: Request): Promise<void> {
    return r.est === r.actual ? Promise.resolve() : this.pay(r, r.est, r.actual);
  }

  protected async pay(r: Request, held: number, cost: number): Promise<void> {
    for (let wait = 100; ; wait = Math.min(2000, wait * 2)) {
      const out = await this.ask(r, "settle", { held, cost }, false);
      if (out.ok) return;
      if (out.ran !== "no") return void this.unsure++; // repeating it could give the units back twice
      await this.clock.sleep(wait);
    }
  }
}

/** The same, and the call starts at once, as in A+: alongside.ts in the terms of the bench. */
export class ElasticBeside extends Elastic {
  private wary = new Set<string>();
  private checks = new Map<number, Promise<Verdict>>();

  override async reserve(r: Request): Promise<Verdict> {
    const id = `${r.key}@${r.region}`;
    const careful = this.wary.has(id);
    const check = this.check(r, careful).then((v) => (v === "ok" ? this.wary.delete(id) : this.wary.add(id), v));
    if (careful) return check;
    this.checks.set(r.id, check);
    return "ok";
  }

  async late(r: Request): Promise<Verdict> {
    const v = await (this.checks.get(r.id) ?? Promise.resolve("ok" as const));
    this.checks.delete(r.id);
    if (v === "ok") return "ok";
    await this.pay(r, 0, r.input);
    return "aborted";
  }
}

/** Hand-tuned by the benchmark, and the same with slower gossip, which is cheaper. The better one counts. */
export const TUNED = { escrow: { horizonMs: 5000, lowWaterMs: 2000 }, spawnOpsPerSec: 2, leaderMinOpsPerSec: 1e9 };
export const ADAPTIVE = { policy: "adaptive" };

export const SYSTEMS: Record<string, (seed: number) => Late> = {
  A: (s) => new Central(s),
  "A+": (s) => new Speculative(s),
  E: (s) => new Elastic(s, {}),
  "E*": (s) => new Elastic(s, TUNED),
  "E*slow": (s) => new Elastic(s, { ...TUNED, gossipMs: 500 }),
  "E*+": (s) => new ElasticBeside(s, TUNED),
  X: (s) => new Elastic(s, ADAPTIVE, true),
  "X+": (s) => new ElasticBeside(s, ADAPTIVE, true),
};
