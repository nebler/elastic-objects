/** The v1 object (runtime/examples/ticket-sale.ts) in the v2 API. */
import { counter, defineElastic, log, quantity, register } from "./elastic.js";

export const TicketSale = defineElastic({
  name: "TicketSale",
  state: {
    stock: quantity(),
    released: register(0),
    sales: log<{ ticketId: number; userId: string }>(),
    queue: counter(),
  },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
    s.released.set(tickets);
  },
  methods: ({ read, merge, exclusive }) => ({
    stock: read((s, _: unknown, ctx) => ({ remaining: s.stock.peek(), sinceSyncMs: ctx.sinceSyncMs })),

    join: merge((s, _: { userId: string }) => s.queue.add(1)),

    buy: merge((s, { userId }: { userId: string }) => {
      const ticket = s.stock.take(1);
      if (!ticket) return { soldOut: true } as const;
      s.sales.append({ ticketId: ticket.first, userId });
      return { soldOut: false, ticketId: ticket.first } as const;
    }),

    addTickets: exclusive((s, { n }: { n: number }) => {
      s.stock.put(n); // throws on -5 or NaN, and then nothing below or above has happened
      s.released.set(s.released.value() + n);
      return { total: s.released.value() };
    }),
  }),
});
