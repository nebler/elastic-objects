import { defineElastic, quantity } from "@elastic-objects/runtime";

interface Goods {
  flour: number;
  eggs: number;
}

export const object = defineElastic({
  name: "BakeryPantry",
  state: {
    flour: quantity({ typicalTake: 175 }),
    eggs: quantity({ typicalTake: 3 }),
  },
  create(s, { flour, eggs }: Goods) {
    if (flour !== 0) s.flour.put(flour);
    if (eggs !== 0) s.eggs.put(eggs);
  },
  methods: ({ read, merge, exclusive }) => ({
    // Takes from the share of the nearest copy. Both ingredients, or neither.
    bake: merge((s, { flour, eggs }: Goods) => {
      // Ask for the scarcer one first, so that a refusal rarely has to put anything back.
      const eggsFirst = s.eggs.peek() / 3 < s.flour.peek() / 175;
      const [a, na, b, nb] = eggsFirst
        ? ([s.eggs, eggs, s.flour, flour] as const)
        : ([s.flour, flour, s.eggs, eggs] as const);
      if (na !== 0 && !a.take(na)) return { ok: false };
      if (nb !== 0 && !b.take(nb)) {
        if (na !== 0) a.put(na);
        return { ok: false };
      }
      return { ok: true };
    }),

    // At the leader, so that any region can bake with it as soon as it is answered.
    deliver: exclusive((s, { flour, eggs }: Goods) => {
      if (flour !== 0) s.flour.put(flour);
      if (eggs !== 0) s.eggs.put(eggs);
      return { ok: true };
    }),

    pantry: read((s, _: {}) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
