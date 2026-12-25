import { defineElastic, quantity } from "@elastic-objects/runtime";

type Amounts = { flour: number; eggs: number };

export const object = defineElastic({
  name: "BakeryPantry",
  // Both ingredients are used up and never go below zero. Copies hold shares, so a bake waits for nobody.
  state: { flour: quantity({ typicalTake: 175 }), eggs: quantity({ typicalTake: 3 }) },
  create(s, { flour, eggs }: Amounts) {
    s.flour.put(flour);
    s.eggs.put(eggs);
  },
  methods: ({ read, merge, exclusive }) => ({
    bake: merge((s, { flour, eggs }: Amounts) => {
      // Ask for the scarcer ingredient first, so that a refusal usually has nothing to give back.
      // The peeks only choose the order: whether there is enough is decided by take().
      const flourFirst = s.flour.peek() * eggs <= s.eggs.peek() * flour;
      const first = flourFirst ? s.flour : s.eggs;
      const second = flourFirst ? s.eggs : s.flour;
      const n1 = flourFirst ? flour : eggs;
      const n2 = flourFirst ? eggs : flour;
      if (n1 > 0 && !first.take(n1)) return { ok: false };
      if (n2 > 0 && !second.take(n2)) {
        first.put(n1); // nothing is set aside
        return { ok: false };
      }
      return { ok: true };
    }),

    // At the leader, so that once a delivery is answered every region can draw on it.
    deliver: exclusive((s, { flour, eggs }: Amounts) => {
      s.flour.put(flour);
      s.eggs.put(eggs);
      return { ok: true };
    }),

    pantry: read((s, _: {}) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
