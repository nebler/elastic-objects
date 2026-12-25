import { defineElastic, register, set } from "@elastic-objects/runtime";

interface Draw {
  winner: string;
  entrants: string[];
}

/** FNV-1a: methods may not use Math.random, so the pick comes from the leader's clock and the call's key. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export const object = defineElastic({
  name: "Raffle",
  state: {
    people: set<string>(),
    result: register<Draw | null>(null),
  },
  create(_s, _: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    // A merge, so that it is answered locally. A copy that has not yet heard of the draw may
    // still say ok: true, which the task allows: such an entry may be left out.
    enter: merge((s, { person }: { person: string }) => {
      if (s.result.peek() !== null) return { ok: false };
      s.people.add(person);
      return { ok: true };
    }),

    // Sees every entry acknowledged before the call began, on every copy. Only the first
    // run picks; every later one returns what was stored.
    draw: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
      let drawn = s.result.value();
      if (drawn === null) {
        const entrants = [...s.people.value()].sort();
        if (entrants.length === 0) throw new Error("nobody has entered");
        const winner = entrants[hash(`${ctx.now}|${ctx.key ?? ""}`) % entrants.length]!;
        drawn = { winner, entrants };
        s.result.set(drawn);
      }
      return { winner: drawn.winner, entrants: [...drawn.entrants] };
    }),

    status: read((s, _: {}, ctx) => {
      const drawn = s.result.peek();
      // A draw never changes, so only "not drawn" can be out of date.
      if (drawn === null && ctx.stalenessMs > 5000) throw new Error("this copy is too far behind");
      return { drawn: drawn !== null, winner: drawn?.winner ?? null };
    }),
  }),
});
