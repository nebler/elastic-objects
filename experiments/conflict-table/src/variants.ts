/**
 * Methods that are exclusive only because of the field they write. With the
 * field below they can be merges. The checks in tests/ run both this tool and
 * the repository's `explore` over them.
 */
import type { Named } from "./subjects.js";
import { counter, defineElastic, each, log, max, quantity } from "@rt/index.js";

const none = [undefined];

/** `released` was a register. The new total can no longer be the answer. */
export const TicketSale2 = defineElastic({
  name: "TicketSale2",
  state: { stock: quantity(), released: counter(), sales: log<{ ticketId: number; userId: string }>(), queue: counter() },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
    s.released.add(tickets);
  },
  methods: ({ merge }) => ({
    join: merge((s, _: { userId: string }) => s.queue.add(1)),
    buy: merge((s, { userId }: { userId: string }) => {
      const ticket = s.stock.take(1);
      if (!ticket) return { soldOut: true } as const;
      s.sales.append({ ticketId: ticket.first, userId });
      return { soldOut: false, ticketId: ticket.first } as const;
    }),
    addTickets: merge((s, { n }: { n: number }) => {
      s.stock.put(n);
      s.released.add(n);
    }),
  }),
});

/** `open` was a register. Nobody ever opens it again, so "closed" only rises. */
export const Reactions2 = defineElastic({
  name: "Reactions2",
  state: { counts: each(counter()), closed: max() },
  create() {},
  methods: ({ merge }) => ({
    react: merge((s, { emoji }: { emoji: string }) => {
      if (s.closed.peek()) return { counted: false };
      s.counts.at(emoji).add(1);
      return { counted: true };
    }),
    close: merge((s) => s.closed.raise(1)),
  }),
});

/** The lab's budget: `granted` was a register. */
export const Budget2 = defineElastic({
  name: "Budget2",
  state: { cents: quantity(), granted: counter(), spent: counter() },
  create(s, { cents }: { cents: number }) {
    s.cents.put(cents);
    s.granted.add(cents);
  },
  methods: ({ merge }) => ({
    spend: merge((s, { cents }: { cents: number }) => {
      if (!s.cents.take(cents)) return { ok: false };
      s.spent.add(cents);
      return { ok: true };
    }),
    refill: merge((s, { cents }: { cents: number }) => {
      s.cents.put(cents);
      s.granted.add(cents);
    }),
  }),
});

/** The naive gateway: `spent` was a register. */
export const Naive2 = defineElastic({
  name: "Naive2",
  state: { spent: counter() },
  create(_s, _p: {}) {},
  methods: ({ merge }) => ({ record: merge((s, { used }: { used: number }) => s.spent.add(used)) }),
});

/** The scarcity benchmark: `puts` was a register. */
export const Stock2 = defineElastic({
  name: "Stock2",
  state: { units: quantity(), puts: counter() },
  create(s, n: number) {
    s.units.put(n);
  },
  methods: ({ merge }) => ({
    take: merge((s, n: number) => s.units.take(n) !== null),
    put: merge((s, n: number) => {
      s.puts.add(1);
      s.units.put(n);
    }),
  }),
});

/** The central baseline with its labels changed and nothing else. */
export const Central2 = defineElastic({
  name: "Central2",
  state: { free: quantity() },
  create: (s, { amount }: { amount: number }) => s.free.put(amount),
  methods: ({ merge }) => ({
    reserve: merge((s, { amount }: { amount: number }) => s.free.take(amount) !== null),
    settle: merge((s, { back }: { back: number }) => s.free.put(back)),
  }),
});

const v = (def: any, params: unknown, calls: Named["calls"], rule?: Named["rule"]): Named => ({ id: def.name, file: "src/variants.ts", def, params, calls, rule, ruleBy: rule ? "author" : "nobody" });
export const VARIANTS: Named[] = [
  v(TicketSale2, { tickets: 2 }, { join: [{ userId: "u0" }], buy: [{ userId: "u0" }, { userId: "u1" }], addTickets: [{ n: 1 }, { n: 2 }] }, (s) => s.sales.value().length + s.stock.value() === s.released.value()),
  v(Reactions2, undefined, { react: [{ emoji: "a" }, { emoji: "b" }], close: none }),
  v(Budget2, { cents: 5 }, { spend: [{ cents: 2 }, { cents: 3 }], refill: [{ cents: 1 }, { cents: 2 }] }, (s) => s.cents.value() + s.spent.value() === s.granted.value()),
  v(Naive2, {}, { record: [{ used: 2 }, { used: 3 }] }),
  v(Stock2, 3, { take: [1, 2], put: [1, 2] }),
  v(Central2, { amount: 5 }, { reserve: [{ amount: 2 }, { amount: 3 }], settle: [{ back: 1 }, { back: 2 }] }),
];
