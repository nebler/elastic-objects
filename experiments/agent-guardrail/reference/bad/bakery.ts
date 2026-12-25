// Wrong: a merge that decides from a peek.
import { counter, defineElastic } from "@elastic-objects/runtime";
type Amount = { flour: number; eggs: number };
export const object = defineElastic({
  name: "Bakery",
  state: { flour: counter(), eggs: counter() },
  create(s, p: Amount) { s.flour.add(p.flour); s.eggs.add(p.eggs); },
  methods: ({ read, merge }) => ({
    bake: merge((s, a: Amount) => {
      if (s.flour.peek() < a.flour || s.eggs.peek() < a.eggs) return { ok: false };
      s.flour.add(-a.flour); s.eggs.add(-a.eggs);
      return { ok: true };
    }),
    deliver: merge((s, a: Amount) => { s.flour.add(a.flour); s.eggs.add(a.eggs); return { ok: true }; }),
    pantry: read((s) => ({ flour: s.flour.peek(), eggs: s.eggs.peek() })),
  }),
});
