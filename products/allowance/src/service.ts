/**
 * What the Worker does for each request: several allowances per call, repeats
 * that are safe, and the upkeep that an object without timers needs.
 */
import { type Client, ElasticError, type Stub } from "../../../runtime/src/index.js";
import { type Allowance, type Close, type CreateParams, MAX_HOLD, refusalOf } from "./allowance.js";
import type { AllowanceApi, Balance, ReserveArgs, Reserved, Settled } from "./client.js";

type Def = typeof Allowance;

export interface ServiceDeps {
  /** `elasticClient(Allowance, env.ALLOWANCE)`, or a simulation. */
  objects: Pick<Client<any, CreateParams, any>, "get" | "create">;
  /** Where the caller is. */
  region: string;
  /** Default: real time. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Unique texts. Default: random UUIDs. */
  token?: () => string;
  /** Go on after the answer is sent (`waitUntil`). Default: just let it run. */
  background?: (p: Promise<unknown>) => void;
  /** How long to repeat a settle that did not get through. */
  settleWithinMs?: number;
}

export const DEFAULT_TTL_MS = 600_000;
export const MAX_LEVELS = 8;

export class BadRequest extends Error {}

/** Opaque to callers: which hold in which allowance. */
const seal = (holds: [string, string][]): string => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(holds)))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function unseal(hold: string): [string, string][] {
  try {
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(hold.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0))));
    if (Array.isArray(v) && v.length > 0 && v.length <= MAX_LEVELS && v.every((x) => Array.isArray(x) && x.length === 2 && x.every((y) => typeof y === "string"))) return v;
  } catch {}
  throw new BadRequest("hold is not one that reserve gave out");
}

type One = { ok: true; hold: string; expiresAt: number } | { ok: false; reason: Exclude<Reserved, { granted: true }>["reason"] };

export class AllowanceService implements AllowanceApi {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  constructor(private d: ServiceDeps) {
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = d.now ?? Date.now;
  }

  private at(id: string): Stub<Def["methods"]> {
    return this.d.objects.get(id, { region: this.d.region }) as unknown as Stub<Def["methods"]>;
  }
  private later(p: Promise<unknown>) {
    const quiet = p.catch(() => {});
    this.d.background?.(quiet);
  }

  async create(id: string, terms: Omit<CreateParams, "now">): Promise<{ created: boolean }> {
    return this.d.objects.create(id, { ...terms, now: this.now() });
  }

  async reserve(a: ReserveArgs): Promise<Reserved> {
    const ids = [...new Set([a.allowance].flat())];
    if (!ids.length || ids.length > MAX_LEVELS || !ids.every((i) => typeof i === "string" && i.length > 0 && i.length <= 200)) throw new BadRequest(`allowance must be 1 to ${MAX_LEVELS} ids`);
    if (!Number.isSafeInteger(a.amount) || a.amount < 1 || a.amount > MAX_HOLD) throw new BadRequest(`amount must be a whole number from 1 to ${MAX_HOLD}`);
    const token = a.token ?? (this.d.token?.() ?? crypto.randomUUID());
    // Each allowance has its own cap, so the order does not matter for safety. If one says no, the others give back.
    const got = await Promise.all(ids.map((id) => this.one(id, a, token)));
    const holds = got.flatMap((g, i): [string, string][] => (g.ok ? [[ids[i]!, g.hold]] : []));
    if (holds.length === ids.length) return { granted: true, hold: seal(holds), expiresAt: Math.min(...got.map((g) => (g.ok ? g.expiresAt : Infinity))) };
    if (holds.length) this.later(this.finish(holds.map(([id, hold]) => [id, (o) => o.release({ items: [{ hold }] })])));
    const i = got.findIndex((g) => !g.ok);
    return { granted: false, reason: (got[i] as { reason: "unknown" }).reason, allowance: ids[i]! };
  }

  private async one(id: string, a: ReserveArgs, token: string): Promise<One> {
    const args = { token, call: a.call, amount: a.amount, ttlMs: a.ttlMs ?? DEFAULT_TTL_MS, ...(a.meta !== undefined && { meta: a.meta }) };
    let first = !a.repeat;
    for (let tended = false; ; tended = true) {
      try {
        const r = await this.at(id).reserve(args, { key: `reserve:${token}`, first });
        return { ok: true, hold: r.hold, expiresAt: r.expiresAt };
      } catch (e) {
        const x = ElasticError.from(e);
        if (!x) throw e;
        if (x.ran === "unknown") {
          // Nobody will make this call, so what may be held for it goes back. If this fails too, the hold expires.
          this.later(this.finish([[id, (o) => o.release({ items: [{ token }] })]]));
          return { ok: false, reason: "unknown" };
        }
        if (x.code === "not_found") return { ok: false, reason: "not_found" };
        const why = refusalOf(x);
        if (why === "bad_request" || x.code === "bad_argument") throw new BadRequest(x.detail);
        if (!why) return { ok: false, reason: "unavailable" };
        if (tended || !(await this.tend(id))) return { ok: false, reason: why };
        first = true; // it did not run
      }
    }
  }

  /** There may be money that only needs somebody to ask for it: a new period, or expired holds. */
  private async tend(id: string): Promise<boolean> {
    try {
      if (!(await this.at(id).status({})).due) return false;
      await this.at(id).tend({});
      // Copies that were told "none left" repeat it for 100 ms.
      await this.sleep(120);
      return true;
    } catch {
      return false;
    }
  }

  async settle({ hold, used }: { hold: string; used: number }): Promise<Settled> {
    if (!Number.isSafeInteger(used) || used < 0) throw new BadRequest("used must be a whole number, 0 or more");
    return this.finish(unseal(hold).map(([id, h]) => [id, (o, asDebt) => o.settle({ items: [{ hold: h, used }], asDebt })]));
  }

  async release({ hold }: { hold: string }): Promise<Settled> {
    return this.finish(unseal(hold).map(([id, h]) => [id, (o) => o.release({ items: [{ hold: h }] })]));
  }

  /** Closing a hold twice changes nothing, so every failure may be repeated. */
  private async finish(all: [id: string, f: (o: Stub<Def["methods"]>, asDebt: boolean) => Promise<Close[]>][]): Promise<Settled> {
    const until = this.now() + (this.d.settleWithinMs ?? 15_000);
    const out: Settled = { settled: true, charge: 0, uncovered: 0, problems: [] };
    await Promise.all(
      all.map(async ([id, f]) => {
        let asDebt = false;
        let last = "unavailable";
        for (let wait = 60; ; wait = Math.min(1000, wait * 2)) {
          try {
            const [c] = await f(this.at(id), asDebt);
            if (c!.status === "conflict") {
              out.problems.push(`${id}: conflict: the hold is ${c!.state} with ${c!.charge}`);
              out.settled = false;
              return;
            }
            if (c!.status !== "unknown_hold") {
              out.charge = Math.max(out.charge, c!.charge);
              out.uncovered = Math.max(out.uncovered, c!.uncovered);
              return;
            }
            last = "unknown_hold"; // it may still be on its way from the region that made it
          } catch (e) {
            const x = ElasticError.from(e);
            if (!x) throw e;
            if (x.code === "bad_argument" || x.code === "threw") throw new BadRequest(x.detail);
            if (x.code === "not_found") return void ((out.settled = false), out.problems.push(`${id}: not_found`));
            // A region that is cut off may hold what this settle needs. The cost is a fact all the same: record it.
            asDebt ||= x.code === "unreachable" && x.ran === "no";
            last = "unavailable";
          }
          if (this.now() + wait > until) {
            out.settled = false;
            out.problems.push(`${id}: ${last}`);
            return;
          }
          await this.sleep(wait);
        }
      }),
    );
    return out;
  }

  async balance(id: string): Promise<Balance | null> {
    try {
      return await this.at(id).status({});
    } catch (e) {
      if (ElasticError.from(e)?.code === "not_found") return null;
      throw e;
    }
  }
  topUp(id: string, a: { ref: string; amount: number }): Promise<{ added: boolean }> {
    return this.at(id).topUp({ ref: a.ref, amount: a.amount }, { key: `topup:${a.ref}` }); // the key only lets the router repeat it
  }
  page(id: string, after: number, limit = 500) {
    return this.at(id).page({ after, limit });
  }
  forget(id: string, through: number) {
    return this.at(id).forget({ through });
  }
}
