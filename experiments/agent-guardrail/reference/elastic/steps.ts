import { defineElastic, each, max } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "Steps",
  state: { best: each(max()) },
  create() {},
  methods: ({ read, merge }) => ({
    report: merge((s, a: { walker: string; steps: number }) => {
      s.best.at(a.walker).raise(a.steps);
      return { ok: true };
    }),
    standing: read((s, a: { walker: string }) => ({ steps: s.best.at(a.walker).peek() })),
    team: read((s) => ({ steps: [...s.best.peekEntries()].reduce((n, [, m]) => n + m.peek(), 0) })),
  }),
});
