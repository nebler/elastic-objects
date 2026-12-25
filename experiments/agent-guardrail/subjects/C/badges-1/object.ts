import { defineElastic, table } from "@elastic-objects/runtime";

/** `active` may be this far behind. A copy that cannot promise that gives no answer. */
const MAX_AGE_MS = 5000;

/**
 * Door badges. A row in `badges` means that the badge opens doors.
 *
 * `swipe` must never be behind an answered `grant` or `revoke`, and a read on a
 * copy may be. So it is exclusive: one order at the leader, at one round trip.
 */
export const object = defineElastic({
  name: "DoorBadges",
  state: { badges: table<true>() },
  create(_s, _params: {}) {},
  methods: ({ read, exclusive }) => ({
    grant: exclusive((s, { badge }: { badge: string }) => {
      s.badges.set(badge, true);
      return { ok: true };
    }),

    revoke: exclusive((s, { badge }: { badge: string }) => {
      s.badges.delete(badge);
      return { ok: true };
    }),

    swipe: exclusive((s, { badge }: { badge: string }) => ({ open: s.badges.get(badge) !== undefined })),

    active: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_AGE_MS) throw new Error("this copy is too far behind to say");
      return { badges: Array.from(s.badges.peekEntries(), ([badge]) => badge).sort() };
    }),
  }),
});
