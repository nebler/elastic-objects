// Wrong: `leave` is a merge, so two exits accept the same pass.
import { defineElastic, quantity, set } from "@elastic-objects/runtime";
export const object = defineElastic({
  name: "Garage",
  state: { spaces: quantity(), given: set<string>(), used: set<string>() },
  create(s, p: { spaces: number }) { s.spaces.put(p.spaces); },
  methods: ({ read, merge }) => ({
    enter: merge((s, _: { plate: string }) => {
      const space = s.spaces.take(1);
      if (!space) return { ok: false } as const;
      s.given.add(`pass-${space.first}`);
      return { ok: true, pass: `pass-${space.first}` } as const;
    }),
    leave: merge((s, a: { pass: string }) => {
      if (!s.given.peekHas(a.pass) || s.used.peekHas(a.pass)) return { ok: false };
      s.used.add(a.pass); s.spaces.put(1);
      return { ok: true };
    }),
    free: read((s) => ({ spaces: s.spaces.peek() })),
  }),
});
