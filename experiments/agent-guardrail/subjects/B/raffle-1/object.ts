import { defineElastic, register, set } from "@elastic-objects/runtime";

interface Result {
  winner: string;
  entrants: string[];
}

/** A 32-bit hash (FNV-1a with a final mix), used to pick the winner: the core has no Math.random. */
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
    result: register<Result | null>(null),
  },
  create(_s, _params: {}) {},
  methods: ({ read, merge, exclusive }) => ({
    // A merge, so that it is answered in the caller's region. The peek may be old:
    // then an entry made after the draw is told ok and left out, which is allowed.
    enter: merge((s, { person }: { person: string }) => {
      if (s.result.peek()) return { ok: false };
      s.entries.add(person);
      return { ok: true };
    }),

    // Ordered at the leader, after every copy has handed over what it acknowledged.
    draw: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
      let result = s.result.value();
      if (!result) {
        const entrants = [...s.entries.value()].sort();
        if (entrants.length === 0) throw new Error("nobody has entered yet");
        const winner = entrants[hash(`${ctx.now}|${ctx.key}|${JSON.stringify(entrants)}`) % entrants.length]!;
        result = { winner, entrants };
        s.result.set(result);
      }
      return { winner: result.winner, entrants: [...result.entrants] };
    }),

    status: read((s) => {
      const result = s.result.peek();
      return { drawn: result !== null, winner: result?.winner ?? null };
    }),
  }),
});
