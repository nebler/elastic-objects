import { defineElastic, quantity } from "@elastic-objects/runtime";

type Amounts = { flour: number; eggs: number };

export const object = defineElastic({
  name: "BakeryPantry",
  state: { flour: quantity({ typicalTake: 175 }), eggs: quantity({ typicalTake: 3 }) },
  create(s, { flour, eggs }: Amounts) {
    s.flour.put(flour);
    s.eggs.put(eggs);
  },
  methods: ({ read, merge, exclusive }) => ({
    // Runs on the nearest copy, from its share of the units. A null means that
    // the leader could not collect enough from the whole object.
    bake: merge((s, { flour, eggs }: Amounts) => {
      // Ask first for the ingredient that looks scarcer (only a guess, from peek):
      // then a refusal usually has nothing to give back.
      const eggsFirst = s.eggs.peek() * flour < s.flour.peek() * eggs;
      const order: [typeof s.flour, number][] = [
        [s.flour, flour],
        [s.eggs, eggs],
      ];
      if (eggsFirst) order.reverse();
      const [[first, a], [second, b]] = order as [[typeof s.flour, number], [typeof s.flour, number]];
      if (a !== 0 && !first.take(a)) return { ok: false };
      if (b !== 0 && !second.take(b)) {
        if (a !== 0) first.put(a); // nothing is set aside: give the other one back
        return { ok: false };
      }
      return { ok: true };
    }),
    // At the leader, so the units can be found from everywhere once it has answered.
    deliver: exclusive((s, { flour, eggs }: Amounts) => {
      s.flour.put(flour);
      s.eggs.put(eggs);
      return { ok: true };
    }),
    pantry: read((s, _: {}) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
