/**
 * Raffle.
 *
 *  - enter  (merge)      add the name on the nearest copy; a set holds it once
 *  - draw   (exclusive)  at the leader, after it has every acknowledged entry;
 *                        the first one fixes winner and entrants for good
 *  - status (read)       from the nearest copy, refused if it may be too old
 */
import { defineElastic, register, set } from "@elastic-objects/runtime";

interface Draw {
  winner: string;
  entrants: string[];
}

/** Reads may be 5 s behind. Keep a margin for the way back to the caller. */
const MAX_READ_AGE_MS = 4000;

/** FNV-1a with a final mix. Methods may not use Math.random, so the pick is made from the call and the entrants. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export const object = defineElastic({
  name: "Raffle",
  state: {
    entries: set<string>(),
    result: register<Draw | null>(null),
  },
  create(_s, _: Record<string, never>) {},
  methods: ({ read, merge, exclusive }) => ({
    // The peek may be behind: an entry just after the draw can still be told ok, which the task allows.
    enter: merge((s, { person }: { person: string }) => {
      if (s.result.peek()) return { ok: false };
      s.entries.add(person);
      return { ok: true };
    }),

    draw: exclusive({ sees: "acknowledged" }, (s, _: Record<string, never>, ctx) => {
      const done = s.result.value();
      if (done) return { winner: done.winner, entrants: [...done.entrants] };
      const entrants = [...s.entries.value()].sort();
      // Nothing is fixed on an empty draw: the caller tries again.
      if (entrants.length === 0) throw new Error("nobody has entered");
      const winner = entrants[hash(JSON.stringify([ctx.now, ctx.key ?? "", entrants])) % entrants.length]!;
      s.result.set({ winner, entrants });
      return { winner, entrants: [...entrants] };
    }),

    status: read((s, _: Record<string, never>, ctx) => {
      // Only the leader writes the result, so the age of this copy's last sync bounds what it can miss.
      const done = s.result.peek();
      if (!done && ctx.sinceSyncMs > MAX_READ_AGE_MS) throw new Error("this copy is out of date");
      return { drawn: done !== null, winner: done ? done.winner : null };
    }),
  }),
});
