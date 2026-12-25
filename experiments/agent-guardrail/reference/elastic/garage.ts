import { defineElastic, quantity, set, table } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "Garage",
  state: { spaces: quantity(), given: set<string>(), used: table<true>() },
  create(s, p: { spaces: number }) {
    s.spaces.put(p.spaces);
  },
  methods: ({ read, merge, exclusive }) => ({
    enter: merge((s, _: { plate: string }) => {
      const space = s.spaces.take(1);
      if (!space) return { ok: false } as const;
      const pass = `pass-${space.first}`;
      s.given.add(pass);
      return { ok: true, pass } as const;
    }),
    leave: exclusive({ sees: "acknowledged" }, (s, a: { pass: string }) => {
      if (!s.given.value().has(a.pass) || s.used.get(a.pass)) return { ok: false };
      s.used.set(a.pass, true);
      s.spaces.put(1);
      return { ok: true };
    }),
    free: read((s) => ({ spaces: s.spaces.peek() })),
  }),
});
