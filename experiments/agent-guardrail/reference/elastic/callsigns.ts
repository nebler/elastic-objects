import { defineElastic, table } from "@elastic-objects/runtime";

type Who = { sign: string; person: string };
export const object = defineElastic({
  name: "CallSigns",
  state: { holders: table<string>() },
  create() {},
  methods: ({ read, exclusive }) => ({
    claim: exclusive((s, a: Who) => {
      const holder = s.holders.get(a.sign);
      if (holder !== undefined && holder !== a.person) return { ok: false };
      if (holder === undefined) s.holders.set(a.sign, a.person);
      return { ok: true };
    }),
    release: exclusive((s, a: Who) => {
      if (s.holders.get(a.sign) !== a.person) return { ok: false };
      s.holders.delete(a.sign);
      return { ok: true };
    }),
    lookup: read((s, a: { sign: string }) => ({ person: s.holders.peek(a.sign) ?? null })),
  }),
});
