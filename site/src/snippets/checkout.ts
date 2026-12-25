import { defineElastic, log, quantity } from "@elastic-objects/runtime";

export const Checkout = defineElastic({
  name: "Checkout",
  state: {
    seats: quantity(),
    credit: quantity({ typicalTake: 25 }), // one customer's prepaid credit, in cents
    orders: log<{ seat: number; cents: number }>(),
  },
  create(s, { seats, credit }: { seats: number; credit: number }) {
    s.seats.put(seats);
    s.credit.put(credit);
  },
  methods: ({ read, merge }) => ({
    left: read((s) => ({ seats: s.seats.peek(), credit: s.credit.peek() })),
    buy: merge((s, { cents }: { cents: number }) => {
      const seat = s.seats.take(1);
      const paid = s.credit.take(cents);
      if (!seat || !paid) {
        if (seat) s.seats.put(1); // what is not needed goes back, in the same step
        if (paid) s.credit.put(paid.count);
        return null;
      }
      s.orders.append({ seat: seat.first, cents });
      return { seat: seat.first };
    }),
  }),
});
