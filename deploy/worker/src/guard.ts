/**
 * The guard: one Durable Object that every costly call must have permission
 * from. A deployed lab does nothing until it is armed, and an arming ends by
 * itself: when its time is up, when its ops are used up, or when somebody
 * calls /admin/kill. The first and the last also destroy every object.
 */
import { DurableObject } from "cloudflare:workers";
import { type Env, LIMITS } from "./env.js";
import { destroyObject, type Kind } from "./kinds.js";

interface Arming {
  until: number;
  opsLeft: number;
  opsUsed: number;
}

export class GuardDO extends DurableObject<Env> {
  /** Null: disarmed. Ops used since the last save are lost by a crash; the time limit is not. */
  #arming: Arming | null = null;
  #saved = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    void ctx.blockConcurrencyWhile(async () => {
      this.#arming = (await ctx.storage.get<Arming>("arming")) ?? null;
      this.#saved = this.#arming?.opsUsed ?? 0;
    });
  }

  async arm(minutes: number, ops: number) {
    if (!(minutes > 0 && minutes <= LIMITS.armMinutes)) throw new Error(`minutes must be above 0 and at most ${LIMITS.armMinutes}`);
    if (!(ops > 0 && ops <= LIMITS.armOps)) throw new Error(`ops must be above 0 and at most ${LIMITS.armOps}`);
    this.#arming = { until: Date.now() + minutes * 60_000, opsLeft: ops, opsUsed: 0 };
    this.#saved = 0;
    await this.ctx.storage.put("arming", this.#arming);
    await this.ctx.storage.setAlarm(this.#arming.until);
    return this.status();
  }

  /** Up to `n` ops, for the next two seconds, and `back` unused ones of an earlier lease. 0: stop. */
  async lease(n: number, back = 0): Promise<number> {
    const a = this.#arming;
    if (!a || Date.now() >= a.until) return 0;
    const unused = Math.max(0, Math.min(Math.floor(back) || 0, a.opsUsed));
    a.opsLeft += unused;
    a.opsUsed -= unused;
    const got = Math.max(0, Math.min(Math.floor(n) || 0, a.opsLeft));
    a.opsLeft -= got;
    a.opsUsed += got;
    if (a.opsUsed - this.#saved >= 20_000) {
      this.#saved = a.opsUsed;
      await this.ctx.storage.put("arming", a);
    }
    return got;
  }

  /** Written down before the object is made, so that no object can outlive the arming unseen. */
  async register(kind: Kind, id: string) {
    if ((await this.lease(1)) === 0) throw new Error("not armed");
    const all = await this.ctx.storage.list({ prefix: "obj/" });
    const key = `obj/${kind}/${id}`;
    if (!all.has(key) && all.size >= LIMITS.objects) throw new Error(`at most ${LIMITS.objects} objects`);
    await this.ctx.storage.put(key, { kind, id });
  }

  /** The kill switch. Repeat it if something could not be destroyed. */
  async kill() {
    this.#arming = null;
    await this.ctx.storage.delete("arming");
    const failed: string[] = [];
    let destroyed = 0;
    for (const [key, { kind, id }] of await this.ctx.storage.list<{ kind: Kind; id: string }>({ prefix: "obj/" })) {
      try {
        const { silent } = await destroyObject(this.env, kind, id);
        if (silent.length) throw new Error(`no answer from ${silent.join(", ")}`);
        await this.ctx.storage.delete(key);
        destroyed++;
      } catch (e) {
        failed.push(`${key}: ${e}`);
      }
    }
    // Try again later, if nobody else does.
    if (failed.length) await this.ctx.storage.setAlarm(Date.now() + 60_000);
    else await this.ctx.storage.deleteAlarm();
    return { armed: false, destroyed, failed };
  }

  async alarm() {
    // A newer arming may have moved the deadline while this alarm was due.
    if (this.#arming && Date.now() < this.#arming.until - 1000) return void (await this.ctx.storage.setAlarm(this.#arming.until));
    await this.kill();
  }

  async status() {
    const objects = [...(await this.ctx.storage.list({ prefix: "obj/" })).keys()].map((k) => k.slice(4));
    return { armed: !!this.#arming && Date.now() < this.#arming.until, ...this.#arming, objects, limits: LIMITS };
  }
}

export const guard = (env: Env) => env.GUARD.get(env.GUARD.idFromName("guard"), { locationHint: "enam" });

/** Spends leased ops without asking the guard for each. After a kill it runs dry within two seconds. */
export class Meter {
  #left = 0;
  #at = 0;
  #asking: Promise<void> | null = null;
  /** Why there will be no more. Many lanes may wait for one lease: an empty lease means "ask again", and only this means "stop". */
  refused: string | null = null;
  leases = 0;
  constructor(
    private env: Env,
    /** About one second's worth: what is left in a lease when its caller ends is lost. */
    private batch: number,
  ) {}
  async take(): Promise<boolean> {
    while (!this.refused && (this.#left <= 0 || Date.now() - this.#at > 2000)) {
      await (this.#asking ??= this.#ask().finally(() => (this.#asking = null)));
    }
    if (this.refused) return false;
    this.#left--;
    return true;
  }
  async #ask() {
    this.leases++;
    const back = this.#left;
    this.#left = 0;
    const ask = () => guard(this.env).lease(this.batch, back);
    try {
      // A deploy resets the guard: ask once more. If it stays silent, stop.
      this.#left = await ask().catch(ask);
      this.#at = Date.now();
      if (this.#left === 0) this.refused = "the guard said no: killed, out of time or out of budget";
    } catch (e) {
      this.refused = `the guard did not answer: ${e}`;
    }
  }
}
