// Wrong: votes are merges that look at a peek of `closed` and of who voted.
import { counter, defineElastic, each, register, set } from "@elastic-objects/runtime";
export const object = defineElastic({
  name: "Poll",
  state: { voted: set<string>(), counts: each(counter()), closed: register<Record<string, number> | null>(null), options: register<string[]>([]) },
  create(s, p: { options: string[] }) { s.options.set(p.options); },
  methods: ({ read, merge, exclusive }) => ({
    vote: merge((s, a: { pupil: string; option: string }) => { if (s.closed.peek() || s.voted.peekHas(a.pupil)) return { accepted: false }; s.voted.add(a.pupil); s.counts.at(a.option).add(1); return { accepted: true }; }),
    close: exclusive({ sees: "acknowledged" }, (s, _: {}) => { const r = s.closed.value() ?? Object.fromEntries(s.options.value().map((o) => [o, s.counts.at(o).value()])); s.closed.set({ ...r }); return { result: { ...r } }; }),
    tally: read((s) => ({ counts: Object.fromEntries(s.options.peek().map((o) => [o, s.counts.at(o).peek()])), closed: s.closed.peek() !== null })),
  }),
});
