/** The TypeScript client. No dependencies: copy this file into a gateway if that is easier. */

export type Amount = number;

export type Reserved =
  | { granted: true; hold: string; expiresAt: number }
  /**
   * exhausted    the allowance cannot cover it
   * in_debt      earlier calls cost more than they had reserved; a top-up or a refund pays that first
   * not_found    no such allowance
   * unavailable  nobody can say now. Nothing is held. Retry, or refuse
   * unknown      the answer was lost. Do not make the call: a hold that was made is being released
   */
  | { granted: false; reason: "exhausted" | "in_debt" | "not_found" | "unavailable" | "unknown"; allowance?: string };

export interface ReserveArgs {
  /** One id, or several that all have to agree, e.g. ["org:acme", "key:k1"]. */
  allowance: string | string[];
  /**
   * Your name for this call to a provider. It is shown on the receipt. Every
   * `reserve` makes a new hold, also under the same name: a second attempt at
   * the provider may cost money again.
   */
  call: string;
  /** The most the call can cost: prompt tokens plus max_tokens, at the price of the model. In micro-dollars. */
  amount: Amount;
  /** Longer than the call can take. Default: 10 minutes. */
  ttlMs?: number;
  /** Shown on the receipt. */
  meta?: string;
  /** Set by the client: one per `reserve`, so that a repeated request makes one hold. */
  token?: string;
  /** Set by the client: this token has been sent before. */
  repeat?: boolean;
}

export interface Settled {
  /** False: not recorded. `used` is not in the books yet, and the hold still is. Send it again. */
  settled: boolean;
  charge: Amount;
  /** What the allowance could not pay. Zero if the amount reserved was an upper bound. */
  uncovered: Amount;
  /** Per allowance, if something was unusual: "conflict", "unknown_hold", "unavailable". */
  problems: string[];
}

export interface Balance {
  free: Amount;
  held: Amount;
  charged: Amount;
  minted: Amount;
  debt: Amount;
  limit: Amount;
  openHolds: number;
  expiredHolds: number;
  periodEndsAt?: number;
  due: boolean;
  /** Writes made elsewhere in this last time may be missing. */
  stalenessMs: number;
}

export interface AllowanceApi {
  reserve(a: ReserveArgs): Promise<Reserved>;
  /** The call was made and cost `used`. Not on the way of the answer to the user: do it afterwards. Safe to repeat. */
  settle(a: { hold: string; used: Amount }): Promise<Settled>;
  /** The call was certainly not made, or the provider refused it unbilled. Safe to repeat. */
  release(a: { hold: string }): Promise<Settled>;
  balance(allowance: string): Promise<Balance | null>;
  topUp(allowance: string, a: { ref: string; amount: Amount }): Promise<{ added: boolean }>;
}

export class AllowanceHttpClient implements AllowanceApi {
  constructor(private o: { url: string; token: string; region?: string; timeoutMs?: number; fetch?: typeof fetch }) {}

  private async post(path: string, body: unknown): Promise<any> {
    const res = await (this.o.fetch ?? fetch)(`${this.o.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}`, ...(this.o.region && { "x-allowance-region": this.o.region }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.o.timeoutMs ?? 12_000),
    });
    const out = (await res.json()) as any;
    if (res.status >= 500 || res.status === 400 || res.status === 401) throw new Error(`allowance: ${res.status} ${out?.error ?? ""}`);
    return out;
  }

  /** Repeats what is safe to repeat. */
  private async again<T>(f: (attempt: number) => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await f(i);
      } catch (e) {
        if (i >= 3 || /allowance: 40/.test(String(e))) throw e;
        await new Promise((r) => setTimeout(r, 100 * 2 ** i));
      }
    }
  }

  async reserve(a: ReserveArgs): Promise<Reserved> {
    try {
      // The first answer may be lost after the hold was made, so a second attempt says that it is one.
      const token = crypto.randomUUID();
      return await this.again((i) => this.post("/v1/reserve", { ...a, token, ...(i > 0 && { repeat: true }) }));
    } catch (e) {
      if (/allowance: 40/.test(String(e))) throw e;
      return { granted: false, reason: "unknown" }; // if a hold was made, it expires
    }
  }
  settle(a: { hold: string; used: Amount }): Promise<Settled> {
    return this.again(() => this.post("/v1/settle", a));
  }
  release(a: { hold: string }): Promise<Settled> {
    return this.again(() => this.post("/v1/release", a));
  }
  async balance(allowance: string): Promise<Balance | null> {
    const r = await this.again(() => this.post("/v1/balance", { allowance }));
    return r.error === "not_found" ? null : r;
  }
  topUp(allowance: string, a: { ref: string; amount: Amount }): Promise<{ added: boolean }> {
    return this.again(() => this.post("/v1/topup", { allowance, ...a }));
  }
  create(allowance: string, terms: { amount: Amount; refill?: { everyMs: number } | { every: "month" }; onExpire?: "charge" | "refund"; maxTtlMs?: number }): Promise<{ created: boolean }> {
    return this.again(() => this.post("/v1/create", { allowance, ...terms }));
  }
}

export type Guarded<T> = { ok: true; value: T; settled: Promise<Settled> } | { ok: false; reason: Exclude<Reserved, { granted: true }>["reason"]; allowance?: string };

/** Thrown by a call that certainly cost nothing: a refused connection, a 4xx or a 429 from the provider. */
export class NotBilled extends Error {}

/**
 * Reserve, call, settle. If the call fails in any way but `NotBilled`, nobody
 * knows what it cost, so the hold is settled in full.
 */
export async function guarded<T>(api: AllowanceApi, a: ReserveArgs, call: () => Promise<{ value: T; used: Amount }>): Promise<Guarded<T>> {
  const r = await api.reserve(a);
  if (!r.granted) return { ok: false, reason: r.reason, ...(r.allowance !== undefined && { allowance: r.allowance }) };
  try {
    const { value, used } = await call();
    return { ok: true, value, settled: api.settle({ hold: r.hold, used }) };
  } catch (e) {
    await (e instanceof NotBilled ? api.release({ hold: r.hold }) : api.settle({ hold: r.hold, used: a.amount })).catch(() => {}); // else it expires, which charges it in full as well
    throw e;
  }
}
