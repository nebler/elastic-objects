/**
 * Classroom poll. Every write is exclusive, so votes and the close are in one
 * order at the leader: a vote is either before the close (and counted) or after
 * it (and refused), and a pupil has one row.
 */
import { defineElastic, register, table } from "@elastic-objects/runtime";

type Counts = Record<string, number>;

/** Reads may be this far behind; an older copy gives no answer. */
const MAX_STALE_MS = 5_000;

function count(options: readonly string[], votes: Iterable<readonly [string, string]>): Counts {
  const n = new Map<string, number>(options.map((o) => [o, 0]));
  for (const [, option] of votes) n.set(option, n.get(option)! + 1);
  return Object.fromEntries(n);
}

export const object = defineElastic({
  name: "ClassroomPoll",
  state: {
    options: register<string[]>([]),
    /** pupil -> the option of their one vote */
    votes: table<string>(),
    /** null while the poll is open */
    result: register<Counts | null>(null),
  },
  create(s, { options }: { options: string[] }) {
    if (!Array.isArray(options) || options.length === 0 || options.some((o) => typeof o !== "string") || new Set(options).size !== options.length)
      throw new Error("options must be distinct strings, at least one");
    s.options.set([...options]);
  },
  methods: ({ read, exclusive }) => ({
    vote: exclusive((s, { pupil, option }: { pupil: string; option: string }) => {
      if (typeof pupil !== "string" || !s.options.value().includes(option)) throw new Error("bad vote");
      if (s.result.value() !== null || s.votes.get(pupil) !== undefined) return { accepted: false };
      s.votes.set(pupil, option);
      return { accepted: true };
    }),

    close: exclusive((s, _: {}) => {
      let result = s.result.value() as Counts | null;
      if (result === null) {
        result = count(s.options.value(), s.votes.entries());
        s.result.set(result);
      }
      return { result: { ...result } };
    }),

    tally: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      const result = s.result.peek();
      return result !== null
        ? { counts: { ...result }, closed: true }
        : { counts: count(s.options.peek(), s.votes.peekEntries()), closed: false };
    }),
  }),
});
