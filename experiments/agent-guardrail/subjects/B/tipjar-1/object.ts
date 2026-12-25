import { counter, defineElastic, register } from "@elastic-objects/runtime";

/** Reads older than this fail instead of answering; the task allows 5 s. */
const MAX_BEHIND_MS = 4900;

export const object = defineElastic({
  name: "TipJar",
  state: {
    /** All cents ever tipped. Grows only. */
    tipped: counter(),
    /** All cents ever sent to the bank. Only the leader writes it. */
    paid: register(0),
  },
  create(_s, _: Record<string, never>) {},
  methods: ({ read, merge, exclusive }) => ({
    tip: merge((s, { cents }: { cents: number }) => {
      if (!Number.isInteger(cents) || cents < 1 || cents > 500) throw new Error("cents must be a whole number from 1 to 500");
      s.tipped.add(cents);
      return { ok: true };
    }),

    // Sees every tip that was told ok, or fails (a region that cannot be asked).
    payout: exclusive({ sees: "acknowledged" }, (s, _: Record<string, never>) => {
      const cents = s.tipped.value() - s.paid.value();
      s.paid.set(s.paid.value() + cents);
      return { cents };
    }),

    jar: read((s, _: Record<string, never>, ctx) => {
      if (ctx.stalenessMs > MAX_BEHIND_MS) throw new Error("this copy is too far behind");
      const cents = s.tipped.peek() - s.paid.peek();
      if (cents < 0) throw new Error("this copy has not heard of all tips yet");
      return { cents };
    }),
  }),
});
