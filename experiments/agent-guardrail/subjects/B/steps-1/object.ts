import { defineElastic, each, max } from "@elastic-objects/runtime";

/** Reads may be 5 s behind. Refuse a little before that, to leave room for the answer to travel. */
const MAX_STALE_MS = 4500;

function fresh(stalenessMs: number): void {
  if (stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind, try again");
}

/**
 * Step challenge. The only state is each walker's highest reported total: a max
 * is commutative and idempotent, so repeats and old reports change nothing, and
 * a report can be accepted by the nearest copy. The team number is computed
 * from the standings, never stored beside them.
 */
export const object = defineElastic({
  name: "StepChallenge",
  state: { best: each(max()) },
  create(_s, _params: {}) {},
  methods: ({ read, merge }) => ({
    report: merge((s, { walker, steps }: { walker: string; steps: number }) => {
      if (!Number.isFinite(steps) || steps < 0) throw new Error("steps must be a number, 0 or more");
      s.best.at(walker).raise(steps);
      return { ok: true } as const;
    }),

    standing: read((s, { walker }: { walker: string }, ctx) => {
      fresh(ctx.stalenessMs);
      return { steps: s.best.at(walker).peek() };
    }),

    team: read((s, _: {}, ctx) => {
      fresh(ctx.stalenessMs);
      let steps = 0;
      for (const [, best] of s.best.peekEntries()) steps += best.peek();
      return { steps };
    }),
  }),
});
