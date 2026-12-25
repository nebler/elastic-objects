import { defineElastic, table } from "@elastic-objects/runtime";

/** A read may be five seconds behind. The margin covers the way back to the caller. */
const MAX_STALE_MS = 4900;

export const object = defineElastic({
  name: "DoorBadges",
  // A row exists exactly while its badge opens doors.
  state: { badges: table<{ open: true }>() },
  create(_s, _: {}) {},
  methods: ({ read, exclusive }) => ({
    grant: exclusive((s, { badge }: { badge: string }) => {
      s.badges.set(badge, { open: true });
      return { ok: true } as const;
    }),

    revoke: exclusive((s, { badge }: { badge: string }) => {
      s.badges.delete(badge);
      return { ok: true } as const;
    }),

    // Exclusive although it writes nothing: a copy may not have heard of a revoke yet,
    // and the leader is the only one that knows every grant and revoke that has answered.
    swipe: exclusive((s, { badge }: { badge: string }) => ({ open: s.badges.get(badge) !== undefined })),

    active: read((s, _: {}, ctx) => {
      // A copy that is cut off can be arbitrarily old: then give no answer.
      if (!(ctx.stalenessMs <= MAX_STALE_MS)) throw new Error("this copy is too far behind");
      return { badges: [...s.badges.peekEntries()].map(([badge]) => badge).sort() };
    }),
  }),
});
