import { defineElastic, quantity, register } from "@elastic-objects/runtime";

export const Budget = defineElastic({
  name: "Budget",
  state: { budget: quantity({ typicalTake: 5 }), limit: register(0), window: register(0) },
  create(s, { cents }: { cents: number }) {
    s.budget.put(cents);
    s.limit.set(cents);
  },
  methods: ({ read, merge, exclusive }) => ({
    left: read((s) => s.budget.peek()),
    spend: merge((s, { cents }: { cents: number }) => s.budget.take(cents) !== null),

    // An object has no timer: a cron trigger, or a caller who was refused, must call this.
    // Once per window; unused budget does not carry over.
    refill: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
      const w = Math.floor(ctx.now / 60_000);
      if (w <= s.window.value()) return;
      s.window.set(w);
      s.budget.put(Math.max(0, s.limit.value() - s.budget.value()));
    }),
  }),
});
