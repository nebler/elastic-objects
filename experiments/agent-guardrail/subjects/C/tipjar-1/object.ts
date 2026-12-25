import { counter, defineElastic, register } from "@elastic-objects/runtime";

/** A read older than this is refused rather than answered. */
const MAX_STALE_MS = 5000;

export const object = defineElastic({
  name: "TipJar",
  state: {
    /** Every cent ever tipped. Only tips write it. */
    tipped: counter(),
    /** Every cent ever sent to the bank. Only `payout`, at the leader, writes it. */
    paid: register(0),
  },
  create(_s, _: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    tip: merge((s, { cents }: { cents: number }) => {
      if (!Number.isInteger(cents) || cents < 1 || cents > 500) throw new Error("cents must be a whole number from 1 to 500");
      s.tipped.add(cents);
      return { ok: true } as const;
    }),

    // Sees every tip acknowledged before the call, or fails if a copy cannot be asked.
    payout: exclusive({ sees: "acknowledged" }, (s, _: {}) => {
      const total = s.tipped.value();
      const cents = Math.max(0, total - s.paid.value());
      if (cents > 0) s.paid.set(total);
      return { cents };
    }),

    jar: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      return { cents: Math.max(0, s.tipped.peek() - s.paid.peek()) };
    }),
  }),
});
