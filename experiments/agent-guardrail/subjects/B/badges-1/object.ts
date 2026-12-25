import { defineElastic, table } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "DoorBadges",
  // A row per badge that opens doors. Only the leader writes it, in one order.
  state: { badges: table<true>() },
  create(_s, _params: {}) {},
  methods: ({ read, exclusive }) => ({
    grant: exclusive((s, { badge }: { badge: string }) => {
      s.badges.set(badge, true);
      return { ok: true } as const;
    }),
    revoke: exclusive((s, { badge }: { badge: string }) => {
      s.badges.delete(badge);
      return { ok: true } as const;
    }),
    // Writes nothing, but is exclusive on purpose: a copy may not have heard of a
    // revocation yet. The leader has seen every grant and revoke that was answered,
    // and a door that cannot reach it gets an error.
    swipe: exclusive((s, { badge }: { badge: string }) => ({ open: s.badges.get(badge) !== undefined })),
    // The wall display: from the nearest copy, refused if it may be too old.
    active: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > 4900) throw new Error("this copy is too far behind");
      return { badges: [...s.badges.peekEntries()].map(([badge]) => badge).sort() };
    }),
  }),
});
