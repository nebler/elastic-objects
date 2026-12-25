/** The smallest budget that can be written with a `quantity`. No holds table: like the baselines, it trusts the caller to settle. */
import { counter, defineElastic, quantity } from "@rt/index.js";

/** Units are $0.0001. A usual hold is about 200 of them. */
export const Allowance = defineElastic({
  name: "Allowance",
  state: { budget: quantity({ typicalTake: 200 }), overrun: counter() },
  create(s, { units }: { units: number }) {
    s.budget.put(units);
  },
  methods: ({ read, merge }) => ({
    reserve: merge((s, { units }: { units: number }) => s.budget.take(units) !== null),
    settle: merge((s, { held, cost }: { held: number; cost: number }) => {
      if (cost < held) s.budget.put(held - cost);
      else if (cost > held && !s.budget.take(cost - held)) s.overrun.add(cost - held);
    }),
    left: read((s) => s.budget.peek()),
  }),
});
