/**
 * TicketSale: the reference object.
 *
 *  - stock      (read)       tickets remaining, from the nearest copy
 *  - join       (merge)      join the queue / hype counter
 *  - buy        (merge)      take one ticket from the stock and record the sale
 *  - addTickets (exclusive)  release more tickets: ordered at the leader
 *
 * `stock.take(1)` spends a ticket that this copy already holds, so a purchase
 * waits for nobody, and two sales can never get the same number.
 */
import { type Settled, counter, defineElastic, log, quantity, register } from "../src/index.js";

export interface SaleRecord {
  ticketId: number;
  userId: string;
}

/** `remaining` lets the demo compute the stock with its own kernel. */
export const defineTicketSale = (remaining?: (released: number, sold: number) => number) =>
  defineElastic({
    name: "TicketSale",
    state: {
      stock: quantity(),
      released: register(0),
      sales: log<SaleRecord>(),
      queue: counter(),
    },
    create(s, { tickets }: { tickets: number }) {
      s.stock.put(tickets);
      s.released.set(tickets);
    },
    methods: ({ read, merge, exclusive }) => ({
      stock: read((s, _: unknown, ctx) => ({
        remaining: remaining ? remaining(s.released.peek(), s.sales.peekSize()) : s.stock.peek(),
        stalenessMs: Math.round(ctx.stalenessMs),
      })),

      join: merge((s, _: { userId: string }) => s.queue.add(1)),

      buy: merge((s, { userId }: { userId: string }) => {
        const ticket = s.stock.take(1);
        if (!ticket) return { soldOut: true } as const;
        s.sales.append({ ticketId: ticket.first, userId });
        return { soldOut: false, ticketId: ticket.first } as const;
      }),

      addTickets: exclusive((s, { n }: { n: number }) => {
        s.stock.put(n); // fails the call on -5 or NaN, and then nothing has happened
        s.released.set(s.released.value() + n);
        return { total: s.released.value() };
      }),
    }),
    summary: (s) => ({ sold: s.sales.peekSize(), remaining: s.stock.peek(), joined: s.queue.peek() }),
  });

export const TicketSale = defineTicketSale();

/** Check the sale's invariants on a snapshot from `audit()` or the test kit. */
export function auditSale(s: Settled<typeof TicketSale>) {
  const sales = s.sales.value();
  const released = s.released.value();
  const unique = new Set(sales.map((x) => x.ticketId)).size;
  const duplicateTickets = sales.length - unique;
  const oversold = Math.max(0, sales.length - released);
  const invalidTickets = sales.filter((x) => !(x.ticketId >= 0 && x.ticketId < released)).length;
  return {
    sold: sales.length,
    uniqueBuyers: new Set(sales.map((x) => x.userId)).size,
    duplicateTickets,
    oversold,
    invalidTickets,
    ok: duplicateTickets === 0 && oversold === 0 && invalidTickets === 0,
  };
}
