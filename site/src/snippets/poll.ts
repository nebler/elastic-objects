import { counter, defineElastic, each, register } from "@elastic-objects/runtime";

export const Poll = defineElastic({
  name: "Poll",
  state: { votes: each(counter()), result: register<Record<string, number> | null>(null) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({
    tally: read((s) => Object.fromEntries([...s.votes.peekEntries()].map(([k, n]) => [k, n.peek()]))),
    vote: merge((s, { option }: { option: string }) => s.votes.at(option).add(1)),

    // Decides from what the leader happens to have heard. Misses votes that are on their way.
    closeNow: exclusive((s) => {
      s.result.set(Object.fromEntries([...s.votes.peekEntries()].map(([k, n]) => [k, n.peek()])));
      return s.result.value();
    }),

    // Asks every copy first. Counts every vote acknowledged before the call.
    closeExact: exclusive({ sees: "acknowledged" }, (s) => {
      s.result.set(Object.fromEntries([...s.votes.entries()].map(([k, n]) => [k, n.value()])));
      return s.result.value();
    }),
  }),
});
