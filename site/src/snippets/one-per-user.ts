import { defineElastic, log, quantity, table } from "@elastic-objects/runtime";

/** WRONG: a merge that decides from a `peek()`. It compiles. */
export const Wrong = defineElastic({
  name: "OnePerUser",
  state: { stock: quantity(), sales: log<string>() },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
  },
  methods: ({ merge }) => ({
    buy: merge((s, { user }: { user: string }) => {
      if (s.sales.peek().includes(user)) return "already has one";
      if (!s.stock.take(1)) return "sold out";
      s.sales.append(user);
      return "sold";
    }),
  }),
});

/** RIGHT: a rule about identity needs the leader. */
export const Right = defineElastic({
  name: "OnePerUser",
  state: { stock: quantity(), sales: table<{ ticket: number }>() },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
  },
  methods: ({ exclusive }) => ({
    buy: exclusive((s, { user }: { user: string }) => {
      if (s.sales.get(user)) return "already has one";
      const ticket = s.stock.take(1);
      if (!ticket) return "sold out";
      s.sales.set(user, { ticket: ticket.first });
      return "sold";
    }),
  }),
});
