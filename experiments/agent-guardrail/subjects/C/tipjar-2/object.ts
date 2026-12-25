import { counter, defineElastic, register } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "TipJar",
  state: {
    /** Every cent ever tipped. Only grows. */
    tipped: counter(),
    /** Every cent ever sent to the bank. Only `payout` raises it. */
    paid: register(0),
  },
  create(_s, _params: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    tip: merge((s, { cents }: { cents: number }) => {
      if (!Number.isInteger(cents) || cents < 1 || cents > 500) throw new Error("cents must be a whole number, 1 to 500");
      s.tipped.add(cents);
      return { ok: true as const };
    }),

    // Asks every copy first, so it misses no tip that was answered before it began.
    // If a copy cannot be reached it fails and pays nothing.
    payout: exclusive({ sees: "acknowledged" }, (s, _: {}) => {
      const cents = Math.max(0, s.tipped.value() - s.paid.value());
      s.paid.set(s.paid.value() + cents);
      return { cents };
    }),

    jar: read((s, _: {}, ctx) => {
      // A copy that has lost touch must not show an old jar: a read may be 5 s behind, no more.
      if (ctx.stalenessMs > 5000) throw new Error("this copy is too far behind");
      return { cents: Math.max(0, s.tipped.peek() - s.paid.peek()) };
    }),
  }),
});
