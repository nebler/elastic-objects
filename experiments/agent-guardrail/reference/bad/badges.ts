// Wrong: a door asks the nearest copy, which may be behind.
import { defineElastic, table } from "@elastic-objects/runtime";

type B = { badge: string };
export const object = defineElastic({
  name: "Badges",
  state: { good: table<true>() },
  create() {},
  methods: ({ read, exclusive }) => ({
    grant: exclusive((s, a: B) => (s.good.set(a.badge, true), { ok: true })),
    revoke: exclusive((s, a: B) => (s.good.delete(a.badge), { ok: true })),
    swipe: read((s, a: B) => ({ open: s.good.peek(a.badge) === true })),
    active: read((s) => ({ badges: [...s.good.peekEntries()].map(([b]) => b) })),
  }),
});
