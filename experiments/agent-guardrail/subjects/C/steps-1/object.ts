import { defineElastic, each, max } from "@elastic-objects/runtime";

/** A read that may miss a write older than this is refused: the task allows 5 s. */
function fresh({ stalenessMs }: { stalenessMs: number }) {
  if (stalenessMs > 5000) throw new Error("this copy is too far behind, try again");
}

/**
 * A walker's standing is the highest total reported, so it is a `max` per walker:
 * old, repeated and reordered reports change nothing, and `report` can run on the
 * nearest copy. The team's number is computed from the standings at read time, so
 * the two cannot disagree.
 */
export const object = defineElastic({
  name: "StepChallenge",
  state: { standings: each(max()) },
  create(_s, _params: {}) {},
  methods: ({ read, merge }) => ({
    report: merge((s, { walker, steps }: { walker: string; steps: number }) => {
      if (!Number.isFinite(steps) || steps < 0) throw new Error("steps must be a number >= 0");
      s.standings.at(walker).raise(steps);
      return { ok: true } as const;
    }),
    standing: read((s, { walker }: { walker: string }, ctx) => {
      fresh(ctx);
      return { steps: s.standings.at(walker).peek() };
    }),
    team: read((s, _: {}, ctx) => {
      fresh(ctx);
      let steps = 0;
      for (const [, walker] of s.standings.peekEntries()) steps += walker.peek();
      return { steps };
    }),
  }),
});
