import { defineElastic, register, set } from "@elastic-objects/runtime";

interface Draw {
  winner: string;
  entrants: string[];
}

/** A status that says "not drawn" may not be older than this. */
const MAX_STALE_MS = 5_000;

export const object = defineElastic({
  name: "Raffle",
  state: {
    entered: set<string>(), // a person is in it once, however often they enter
    draw: register<Draw | null>(null), // written once, by the leader
  },
  create(_s, _: Record<string, never>) {},
  methods: ({ read, merge, exclusive }) => ({
    // A copy that has not heard of the draw yet may still say ok: true. Such an
    // entry came during or after the draw, so it may be left out.
    enter: merge((s, { person }: { person: string }) => {
      if (s.draw.peek() !== null) return { ok: false };
      s.entered.add(person);
      return { ok: true };
    }),

    // "acknowledged": sees every entry that was answered before this call began.
    draw: exclusive({ sees: "acknowledged" }, (s, _: Record<string, never>, ctx) => {
      const done = s.draw.value();
      if (done) return { winner: done.winner, entrants: [...done.entrants] };
      const entrants = [...s.entered.value()].sort();
      if (entrants.length === 0) throw new Error("nobody has entered");
      const winner = entrants[pick(`${ctx.now}|${ctx.key ?? ""}`, entrants.length)]!;
      s.draw.set({ winner, entrants });
      return { winner, entrants: [...entrants] };
    }),

    status: read((s, _: Record<string, never>, ctx) => {
      const done = s.draw.peek();
      if (done) return { drawn: true, winner: done.winner as string | null };
      // A copy that has been out of contact does not know whether it is still so.
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      return { drawn: false, winner: null as string | null };
    }),
  }),
});

/** An index below n, from a seed (FNV-1a with a final mix). Methods may not use Math.random. */
function pick(seed: string, n: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) % n;
}
