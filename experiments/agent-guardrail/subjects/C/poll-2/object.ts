/**
 * Classroom poll.
 *
 * `vote` and `close` are exclusive: the leader runs them one at a time, so "one vote per
 * pupil" and "no vote after the close" are decided in one order, and the result holds
 * exactly the accepted votes. `tally` reads the copy in the caller's region.
 */
import { defineElastic, register, table } from "@elastic-objects/runtime";

type Counts = Record<string, number>;

/** How far behind a read may be. A copy that is further behind fails the read. */
const MAX_STALENESS_MS = 5000;

function count(options: readonly string[], votes: Iterable<readonly [string, string]>): Counts {
  const n = new Map<string, number>(options.map((o) => [o, 0]));
  for (const [, option] of votes) n.set(option, (n.get(option) ?? 0) + 1);
  return Object.fromEntries(n);
}

export const object = defineElastic({
  name: "ClassroomPoll",
  state: {
    options: register<readonly string[]>([]),
    /** pupil -> option */
    ballots: table<string>(),
    /** null while the poll is open; written once, by the first `close`. */
    result: register<Counts | null>(null),
  },
  create(s, { options }: { options: string[] }) {
    if (!Array.isArray(options) || options.length === 0 || options.some((o) => typeof o !== "string") || new Set(options).size !== options.length)
      throw new Error("options must be distinct strings, at least one");
    s.options.set([...options]);
  },
  methods: ({ read, exclusive }) => ({
    vote: exclusive((s, { pupil, option }: { pupil: string; option: string }) => {
      if (typeof pupil !== "string" || pupil === "") throw new Error("no pupil");
      if (!s.options.value().includes(option)) throw new Error("unknown option");
      if (s.result.value() !== null || s.ballots.get(pupil) !== undefined) return { accepted: false };
      s.ballots.set(pupil, option);
      return { accepted: true };
    }),

    close: exclusive((s, _: {}) => {
      let result = s.result.value() as Counts | null;
      if (result === null) {
        result = count(s.options.value(), s.ballots.entries());
        s.result.set(result);
      }
      return { result: { ...result } };
    }),

    tally: read((s, _: {}, ctx) => {
      if (ctx.stalenessMs > MAX_STALENESS_MS) throw new Error("this copy is too far behind; try again");
      const result = s.result.peek();
      // Once closed, the counts are the result itself.
      return result === null
        ? { counts: count(s.options.peek(), s.ballots.peekEntries()), closed: false }
        : { counts: { ...result }, closed: true };
    }),
  }),
});
