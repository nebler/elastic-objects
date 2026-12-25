/** The two elastic objects, on real Durable Objects, plus two operator calls that the measurements need. */
import { env as globalEnv } from "cloudflare:workers";
import { counter, defineElastic, log, quantity, register } from "@elastic-objects/runtime";
import { elasticObject } from "@elastic-objects/runtime/cloudflare";
import { type Env, runtimeOptions } from "./env.js";
import { type Where, whereAmI } from "./where.js";

/** v2 is what a mid-run redeploy ships: one more field, one more method. */
const V2 = (globalEnv as unknown as Env).BUILD === "v2";

/** runtime/examples/ticket-sale.ts, and in v2 a counter that v1 has never heard of. */
export const Sale = defineElastic({
  name: "Sale",
  state: {
    stock: quantity(),
    released: register(0),
    sales: log<{ ticketId: number; userId: string }>(),
    queue: counter(),
    ...((V2 ? { notes: counter() } : {}) as { notes: ReturnType<typeof counter> }),
  },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
    s.released.set(tickets);
  },
  methods: ({ read, merge, exclusive }) => {
    const v1 = {
      stock: read((s, _: unknown, ctx) => ({ remaining: s.stock.peek(), stalenessMs: Math.round(ctx.stalenessMs) })),
      join: merge((s) => s.queue.add(1)),
      buy: merge((s, { userId }: { userId: string }) => {
        const ticket = s.stock.take(1);
        if (!ticket) return { soldOut: true } as const;
        s.sales.append({ ticketId: ticket.first, userId });
        return { soldOut: false, ticketId: ticket.first } as const;
      }),
      addTickets: exclusive((s, { n }: { n: number }) => {
        s.stock.put(n);
        s.released.set(s.released.value() + n);
        return { total: s.released.value() };
      }),
    };
    const v2 = { note: merge((s) => s.notes.add(1)) };
    return { ...v1, ...((V2 ? v2 : {}) as typeof v2) };
  },
  summary: (s) => ({ sold: s.sales.peekSize(), remaining: s.stock.peek(), joined: s.queue.peek() }),
});

/** A spend budget in whole cents. `spent` counts what was acknowledged, so the audit can compare it with the books. */
export const Budget = defineElastic({
  name: "Budget",
  state: { cents: quantity({ typicalTake: 12 }), granted: register(0), spent: counter() },
  create(s, { cents }: { cents: number }) {
    s.cents.put(cents);
    s.granted.set(cents);
  },
  methods: ({ read, merge, exclusive }) => ({
    left: read((s) => s.cents.peek()),
    spend: merge((s, { cents }: { cents: number }) => {
      if (!s.cents.take(cents)) return { ok: false };
      s.spent.add(cents);
      return { ok: true };
    }),
    refill: exclusive((s, { cents }: { cents: number }) => {
      s.cents.put(cents);
      s.granted.set(s.granted.value() + cents);
      return { granted: s.granted.value() };
    }),
  }),
  summary: (s) => ({ left: s.cents.peek(), spent: s.spent.peek() }),
});

/**
 * Adds two calls to a runtime class. Both are reachable only through the
 * binding, which only the lab's Workers hold, and those ask for ADMIN_TOKEN first.
 */
function observable(def: typeof Sale | typeof Budget, binding: string) {
  return class extends elasticObject(def, binding, runtimeOptions) {
    #where: Promise<Where> | undefined;
    #instance = crypto.randomUUID();
    /** Where this object really is, and which instance and code answered. */
    async where() {
      this.#where ??= whereAmI(this.env as Env);
      return { ...(await this.#where), instance: this.#instance, build: (this.env as Env).BUILD, alarm: (await this.ctx.storage.getAlarm()) !== null };
    }
    /** Failure injection: lose memory, keep storage. The caller sees an error. */
    async crash() {
      this.ctx.abort("lab: injected crash");
    }
  };
}

export const SaleDO = observable(Sale, "SALES");
export const BudgetDO = observable(Budget, "BUDGETS");
