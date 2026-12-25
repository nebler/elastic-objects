import { defineElastic, register, table } from "@elastic-objects/runtime";

export const object = defineElastic({
  name: "Poll",
  state: { votes: table<string>(), counts: register<Record<string, number>>({}), closed: register(false) },
  create(s, p: { options: string[] }) {
    s.counts.set(Object.fromEntries(p.options.map((o) => [o, 0])));
  },
  methods: ({ read, exclusive }) => ({
    vote: exclusive((s, a: { pupil: string; option: string }) => {
      if (s.closed.value() || s.votes.get(a.pupil) !== undefined) return { accepted: false };
      s.votes.set(a.pupil, a.option);
      const counts = s.counts.value();
      s.counts.set({ ...counts, [a.option]: (counts[a.option] ?? 0) + 1 });
      return { accepted: true };
    }),
    close: exclusive((s, _: {}) => {
      s.closed.set(true);
      return { result: { ...s.counts.value() } };
    }),
    tally: read((s) => ({ counts: { ...s.counts.peek() }, closed: s.closed.peek() })),
  }),
});
