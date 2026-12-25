import { defineElastic, quantity } from "@elastic-objects/runtime";

type Amount = { flour: number; eggs: number };
export const object = defineElastic({
  name: "Bakery",
  // Two to three times a real take: with the honest sizes (175 and 3) callers in asia wait for a borrow more often than not.
  state: { flour: quantity({ typicalTake: 500 }), eggs: quantity({ typicalTake: 8 }) },
  create(s, p: Amount) {
    s.flour.put(p.flour);
    s.eggs.put(p.eggs);
  },
  methods: ({ read, merge }) => ({
    bake: merge((s, a: Amount) => {
      const f = s.flour.take(a.flour), e = s.eggs.take(a.eggs);
      if (f && e) return { ok: true };
      if (f) s.flour.put(a.flour);
      if (e) s.eggs.put(a.eggs);
      return { ok: false };
    }),
    deliver: merge((s, a: Amount) => {
      s.flour.put(a.flour);
      s.eggs.put(a.eggs);
      return { ok: true };
    }),
    pantry: read((s) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
