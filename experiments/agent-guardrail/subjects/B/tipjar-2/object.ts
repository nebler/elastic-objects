import { counter, defineElastic, register } from "@elastic-objects/runtime";

/** Reads may be at most this far behind (TASK: 5 s). */
const MAX_STALE_MS = 5000;

export const object = defineElastic({
  name: "TipJar",
  state: {
    /** All cents ever tipped. Only grows. */
    tipped: counter(),
    /** All cents ever sent to the bank. Written by the leader only. */
    paid: register(0),
  },
  create(_s, _: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    tip: merge((s, { cents }: { cents: number }) => {
      if (!Number.isInteger(cents) || cents < 1 || cents > 500) throw new Error("cents must be a whole number from 1 to 500");
      s.tipped.add(cents);
      return { ok: true } as const;
    }),

    // Ordered at the leader, so no cent is paid twice. It asks every copy first,
    // so it includes every tip that was acknowledged before it began.
    payout: exclusive({ sees: "acknowledged" }, (s, _: {}) => {
      const tipped = s.tipped.value();
      const cents = tipped - s.paid.value();
      if (cents > 0) s.paid.set(tipped);
      return { cents };
    }),

    jar: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      const cents = s.tipped.peek() - s.paid.peek();
      if (cents < 0) throw new Error("this copy is too far behind");
      return { cents };
    }),
  }),
});
