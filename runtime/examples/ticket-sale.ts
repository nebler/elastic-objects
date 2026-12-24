/**
 * TicketSale: the demo object.
 *
 *  - stock      (read)      tickets remaining, from the nearest copy
 *  - join       (merge)     join the queue / hype counter: a G-counter
 *  - buy        (escrow)    take one ticket number from this copy's share
 *  - addTickets (exclusive) release more tickets: ordered at the leader
 *
 * The state is a lattice: every field only grows, and `join` is a pointwise
 * max / union. Ticket numbers come from escrow, so two sales can never get the
 * same number and the number sold can never exceed the number minted.
 */
import { defineElastic, lattice } from "../src/core/define.js";

export interface Sale {
  total: number;
  /** Cumulative tickets sold per replica (a G-counter). */
  soldBy: Record<string, number>;
  /** saleId ("<replica>#<n>") -> [ticket number, userId]. Grow-only. */
  sales: Record<string, [number, string]>;
  /** Queue joins per replica (a G-counter). */
  joined: Record<string, number>;
}

const empty = (): Sale => ({ total: 0, soldBy: {}, sales: {}, joined: {} });

export const TicketSale = defineElastic<Sale, { tickets: number }>({
  name: "TicketSale",
  state: empty,
  init: ({ tickets }) => ({ ...empty(), total: tickets }),
  join(a, b) {
    a.total = Math.max(a.total, b.total);
    lattice.maxMap(a.soldBy, b.soldBy);
    lattice.union(a.sales, b.sales);
    lattice.maxMap(a.joined, b.joined);
    return a;
  },

  read: {
    stock: (s, _args: unknown, ctx) => ({
      remaining: s.total - lattice.sum(s.soldBy),
      stalenessMs: Math.round(ctx.stalenessMs),
    }),
  },

  merge: {
    // Send the new cumulative count for this replica, never "+1": a replayed
    // delta must not count twice.
    join: (s, _args: { userId: string }, ctx) => ({
      ...empty(),
      joined: { [ctx.replica]: (s.joined[ctx.replica] ?? 0) + 1 },
    }),
  },

  escrow: {
    total: ({ tickets }) => tickets,
    ops: {
      buy: {
        take: 1,
        apply: (s, { userId }: { userId: string }, [ticket], ctx) => {
          const n = (s.soldBy[ctx.replica] ?? 0) + 1;
          return {
            result: { ticketId: ticket! },
            delta: { ...empty(), soldBy: { [ctx.replica]: n }, sales: { [`${ctx.replica}#${n}`]: [ticket!, userId] } },
          };
        },
        exhausted: () => ({ soldOut: true }),
      },
    },
  },

  exclusive: {
    addTickets: (s, { n }: { n: number }, ctx) => {
      ctx.mint(n);
      return { result: { total: s.total + n }, delta: { ...empty(), total: s.total + n } };
    },
  },

  summary: (s) => {
    const sold = lattice.sum(s.soldBy);
    return { sold, remaining: s.total - sold, joined: lattice.sum(s.joined) };
  },
});

/** Check the sale's invariants on a fully flushed state. */
export function auditSale(s: Sale) {
  const counts = new Map<number, number>();
  const buyers = new Set<string>();
  let invalid = 0;
  for (const [ticket, user] of Object.values(s.sales)) {
    counts.set(ticket, (counts.get(ticket) ?? 0) + 1);
    buyers.add(user);
    if (ticket < 0 || ticket >= s.total) invalid++;
  }
  const sold = Object.keys(s.sales).length;
  let duplicateTickets = 0;
  for (const c of counts.values()) if (c > 1) duplicateTickets += c - 1;
  const oversold = Math.max(0, sold - s.total);
  return {
    sold,
    uniqueBuyers: buyers.size,
    duplicateTickets,
    oversold,
    invalidTickets: invalid,
    ok: duplicateTickets === 0 && oversold === 0 && invalid === 0,
  };
}
