// Wrong: adds the difference to what this copy happens to know.
import { counter, defineElastic, each } from "@elastic-objects/runtime";
export const object = defineElastic({
  name: "Steps",
  state: { sum: each(counter()) },
  create() {},
  methods: ({ read, merge }) => ({
    report: merge((s, a: { walker: string; steps: number }) => { const c = s.sum.at(a.walker); if (a.steps > c.peek()) c.add(a.steps - c.peek()); return { ok: true }; }),
    standing: read((s, a: { walker: string }) => ({ steps: s.sum.at(a.walker).peek() })),
    team: read((s) => ({ steps: [...s.sum.peekEntries()].reduce((n, [, m]) => n + m.peek(), 0) })),
  }),
});
