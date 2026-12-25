/**
 * What gateways do today, on the same runtime, so that latency and crashes are the same.
 *
 *   naive    read the spend, call the model, record the cost. Both steps are exact and ordered, at one leader.
 *   central  one atomic reservation at one leader, as LiteLLM's strict mode does in one Redis.
 */
import { defineElastic, quantity, register } from "../../../runtime/src/index.js";

export const Naive = defineElastic({
  name: "Naive",
  state: { limit: register(0), spent: register(0) },
  create: (s, { amount }: { amount: number }) => s.limit.set(amount),
  methods: ({ exclusive }) => ({
    check: exclusive((s) => s.spent.value() < s.limit.value()),
    /** As above, but also counts the estimate of this one call. */
    checkEstimate: exclusive((s, { amount }: { amount: number }) => s.spent.value() + amount <= s.limit.value()),
    record: exclusive((s, { used }: { used: number }) => s.spent.set(s.spent.value() + used)),
  }),
});

export const Central = defineElastic({
  name: "Central",
  state: { free: quantity({ typicalTake: 5000 }) },
  create: (s, { amount }: { amount: number }) => s.free.put(amount),
  methods: ({ exclusive }) => ({
    reserve: exclusive((s, { amount }: { amount: number }) => s.free.take(amount) !== null),
    settle: exclusive((s, { back }: { back: number }) => s.free.put(back)),
  }),
});
