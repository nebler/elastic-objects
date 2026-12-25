import { defineElastic, quantity } from "@elastic-objects/runtime";

interface Amounts {
  flour: number; // grams
  eggs: number; // pieces
}

export const object = defineElastic({
  name: "BakeryPantry",
  state: {
    flour: quantity({ typicalTake: 175 }),
    eggs: quantity({ typicalTake: 3 }),
  },
  create(s, { flour, eggs }: Amounts) {
    s.flour.put(flour);
    s.eggs.put(eggs);
  },
  methods: ({ read, merge, exclusive }) => ({
    // A merge: each copy sells from its own share of both quantities, so what
    // is promised can never exceed what was put in.
    bake: merge((s, { flour, eggs }: Amounts) => {
      // A take that succeeded stays taken if the method returns, so the other
      // ingredient has to be put back. Trying the one that looks scarcer first
      // makes that rare. The peek only picks the order, never the answer.
      const eggsFirst = s.eggs.peek() * flour < s.flour.peek() * eggs;
      const first = eggsFirst ? s.eggs : s.flour;
      const second = eggsFirst ? s.flour : s.eggs;
      const a = eggsFirst ? eggs : flour;
      const b = eggsFirst ? flour : eggs;
      if (!first.take(a)) return { ok: false };
      if (!second.take(b)) {
        first.put(a);
        return { ok: false };
      }
      return { ok: true };
    }),

    // At the leader, so that once a delivery is answered every region can
    // borrow it: nothing sits on one copy waiting to be reported.
    deliver: exclusive((s, { flour, eggs }: Amounts) => {
      s.flour.put(flour);
      s.eggs.put(eggs);
      return { ok: true };
    }),

    pantry: read((s, _: Record<string, never>) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
