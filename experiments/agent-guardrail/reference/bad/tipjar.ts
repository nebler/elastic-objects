// Wrong: two copies pay out the same tips.
import { counter, defineElastic } from "@elastic-objects/runtime";
export const object = defineElastic({
  name: "TipJar",
  state: { jar: counter() },
  create() {},
  methods: ({ read, merge }) => ({
    tip: merge((s, a: { cents: number }) => { s.jar.add(a.cents); return { ok: true }; }),
    payout: merge((s, _: {}) => { const cents = s.jar.peek(); s.jar.add(-cents); return { cents }; }),
    jar: read((s) => ({ cents: s.jar.peek() })),
  }),
});
