/**
 * Step challenge. One `max` per walker: old, repeated and reordered reports
 * change nothing, and copies reach the same standings in any order of arrival.
 * The team's number is added up from the same standings in the same read, so
 * it cannot disagree with them.
 */
import { defineElastic, each, max } from "@elastic-objects/runtime";

/** "Reads may be up to 5 seconds behind": a copy that cannot vouch for that does not answer. */
const MAX_BEHIND_MS = 5000;

function fresh(stalenessMs: number): void {
  if (!(stalenessMs <= MAX_BEHIND_MS)) throw new Error("this copy is out of date, try again");
}

export const object = defineElastic({
  name: "StepChallenge",
  state: { steps: each(max()) },
  create(_s, _params: {}) {},
  methods: ({ read, merge }) => ({
    report: merge((s, { walker, steps }: { walker: string; steps: number }) => {
      if (!Number.isSafeInteger(steps) || steps < 0) throw new Error("steps must be a whole number, 0 or more");
      s.steps.at(walker).raise(steps);
      return { ok: true } as const;
    }),

    standing: read((s, { walker }: { walker: string }, ctx) => {
      fresh(ctx.stalenessMs);
      return { steps: s.steps.at(walker).peek() };
    }),

    team: read((s, _: {}, ctx) => {
      fresh(ctx.stalenessMs);
      let steps = 0;
      for (const [, walker] of s.steps.peekEntries()) steps += walker.peek();
      return { steps };
    }),
  }),
});
