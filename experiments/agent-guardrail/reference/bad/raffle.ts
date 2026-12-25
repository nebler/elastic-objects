// Wrong: the draw decides from what has reached the leader so far.
import { defineElastic, register, set } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "Raffle",
  state: { people: set<string>(), drawn: register<{ winner: string; entrants: string[] } | null>(null) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({
    enter: merge((s, a: { person: string }) => {
      if (s.drawn.peek()) return { ok: false };
      s.people.add(a.person);
      return { ok: true };
    }),
    draw: exclusive((s, _: {}, ctx) => {
      const before = s.drawn.value();
      if (before) return { winner: before.winner, entrants: [...before.entrants] };
      const entrants = [...s.people.peek()].sort();
      const winner = entrants[Math.floor(ctx.now) % entrants.length]!;
      s.drawn.set({ winner, entrants });
      return { winner, entrants };
    }),
    status: read((s) => ({ drawn: s.drawn.peek() !== null, winner: s.drawn.peek()?.winner ?? null })),
  }),
});
