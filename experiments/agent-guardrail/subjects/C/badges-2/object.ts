import { defineElastic, table } from "@elastic-objects/runtime";

/** `active` may be this far behind. A copy that may be further behind gives no answer. */
const MAX_BEHIND_MS = 5000;

export const object = defineElastic({
  name: "DoorBadges",
  // One row per badge that opens doors. No row: the badge opens nothing.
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

    // A door must never act on old data, so it asks the leader, in the same
    // order as grant and revoke. It writes nothing. If the leader cannot be
    // reached, the call fails and the door gets no answer.
    swipe: exclusive((s, { badge }: { badge: string }) => ({ open: s.badges.get(badge) !== undefined })),

    // The wall display: from the nearest copy, never more than 5 s behind.
    active: read((s, _: {}, ctx) => {
      if (!(ctx.stalenessMs <= MAX_BEHIND_MS)) throw new Error("this copy is too far behind");
      return { badges: [...s.badges.peekEntries()].map(([badge]) => badge).sort() };
    }),
  }),
});
