import { counter, defineElastic, register } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "TipJar",
  state: { tipped: counter(), paid: register(0) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({
    tip: merge((s, a: { cents: number }) => {
      s.tipped.add(a.cents);
      return { ok: true };
    }),
    payout: exclusive((s, _: {}) => {
      const cents = s.tipped.peek() - s.paid.value(); // may miss late tips: they stay in the jar
      s.paid.set(s.paid.value() + cents);
      return { cents };
    }),
    jar: read((s) => ({ cents: s.tipped.peek() - s.paid.peek() })),
  }),
});
