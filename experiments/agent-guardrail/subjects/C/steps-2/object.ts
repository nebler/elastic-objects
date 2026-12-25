import { defineElastic, each, max } from "@elastic-objects/runtime";

/** A read that may miss a write older than this fails instead of answering. */
const MAX_BEHIND_MS = 4900;

function fresh(ctx: { stalenessMs: number }) {
  if (!(ctx.stalenessMs <= MAX_BEHIND_MS)) throw new Error("too far behind, try again");
}

export const object = defineElastic({
  name: "StepChallenge",
  state: {
    // The highest total each walker has reported. A max ignores old and repeated
    // reports, and the team number is computed from it, so the two cannot differ.
    steps: each(max()),
  },
  create(_s, _params: {}) {},
  methods: ({ read, merge }) => ({
    report: merge((s, { walker, steps }: { walker: string; steps: number }) => {
      if (typeof walker !== "string") throw new Error("walker must be a string");
      if (!Number.isSafeInteger(steps) || steps < 0) throw new Error("steps must be a whole number, 0 or more");
      s.steps.at(walker).raise(steps);
      return { ok: true as const };
    }),
    standing: read((s, { walker }: { walker: string }, ctx) => {
      if (typeof walker !== "string") throw new Error("walker must be a string");
      fresh(ctx);
      return { steps: s.steps.at(walker).peek() };
    }),
    team: read((s, _: {}, ctx) => {
      fresh(ctx);
      let sum = 0;
      for (const [, m] of s.steps.peekEntries()) sum += m.peek();
      return { steps: sum };
    }),
  }),
});
