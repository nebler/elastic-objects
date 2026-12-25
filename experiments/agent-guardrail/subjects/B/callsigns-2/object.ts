/**
 * Radio call signs.
 *
 * `claim` and `release` compete for one current value per sign, so both are
 * exclusive: the leader runs them one at a time, and each sees all the earlier
 * ones. Only the leader writes, so no two copies can give a sign away. The
 * caller's key makes a repeated call run once and get the same answer.
 *
 * `lookup` reads the nearest copy. It refuses to answer rather than answer with
 * data that may be more than 5 s old.
 */
import { defineElastic, table } from "@elastic-objects/runtime";

/** How far behind a read may be. */
const MAX_STALE_MS = 5000;

export const object = defineElastic({
  name: "CallSigns",
  state: { signs: table<{ person: string }>() },
  create(_s, _params: Record<string, never>) {},
  methods: ({ read, exclusive }) => ({
    claim: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      const holder = s.signs.get(sign);
      if (holder) return { ok: holder.person === person };
      s.signs.set(sign, { person });
      return { ok: true };
    }),

    release: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      if (s.signs.get(sign)?.person !== person) return { ok: false };
      s.signs.delete(sign);
      return { ok: true };
    }),

    lookup: read((s, { sign }: { sign: string }, ctx) => {
      // Only the leader writes here, so what a copy misses is at most as old as
      // its last sync with the leader. (`stalenessMs` also counts merges on
      // other copies, of which there are none: it would stop every region's
      // reads while one region is out of contact.)
      if (ctx.sinceSyncMs > MAX_STALE_MS) throw new Error("this copy is too far behind, try again");
      return { person: s.signs.peek(sign)?.person ?? null };
    }),
  }),
});
