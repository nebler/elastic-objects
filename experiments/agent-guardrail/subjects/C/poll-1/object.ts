import { defineElastic, register, table } from "@elastic-objects/runtime";

/** `counts[i]` belongs to `options[i]`. One value, so a read always sees counts and `closed` of the same moment. */
interface Poll {
  options: string[];
  counts: number[];
  closed: boolean;
}

/** How old a `tally` may be (RULES.md). An older copy gives no answer instead. */
const MAX_STALE_MS = 5000;

const byOption = (p: { readonly options: readonly string[]; readonly counts: readonly number[] }) =>
  Object.fromEntries(p.options.map((o, i) => [o, p.counts[i]!]));

export const object = defineElastic({
  name: "ClassroomPoll",
  state: {
    /** pupil -> the option of their one accepted vote */
    ballots: table<string>(),
    poll: register<Poll>({ options: [], counts: [], closed: false }),
  },
  create(s, { options }: { options: string[] }) {
    if (!Array.isArray(options) || options.length === 0 || !options.every((o) => typeof o === "string") || new Set(options).size !== options.length) {
      throw new Error("options must be distinct strings, at least one");
    }
    s.poll.set({ options: [...options], counts: options.map(() => 0), closed: false });
  },
  // Every write is exclusive: "one vote per pupil" and "only while open" must be
  // decided in one place, in one order with `close`.
  methods: ({ read, exclusive }) => ({
    vote: exclusive((s, { pupil, option }: { pupil: string; option: string }) => {
      const p = s.poll.value();
      const i = p.options.indexOf(option);
      if (typeof pupil !== "string" || i < 0) throw new Error("unknown pupil or option");
      if (p.closed || s.ballots.get(pupil) !== undefined) return { accepted: false };
      s.ballots.set(pupil, option);
      s.poll.set({ options: [...p.options], counts: p.counts.map((n, j) => (j === i ? n + 1 : n)), closed: false });
      return { accepted: true };
    }),

    close: exclusive((s, _: {}) => {
      const p = s.poll.value();
      if (!p.closed) s.poll.set({ options: [...p.options], counts: [...p.counts], closed: true });
      return { result: byOption(p) };
    }),

    tally: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      const p = s.poll.peek();
      return { counts: byOption(p), closed: p.closed };
    }),
  }),
});
