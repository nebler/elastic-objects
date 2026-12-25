/**
 * Classroom poll.
 *
 * "One vote per pupil" and "no vote after close" are decisions that must not be
 * made from old data, so vote and close are both exclusive: the leader runs them
 * one at a time. Only they write, so the leader's state is always exact, and
 * the result given by close holds exactly the votes that were accepted.
 */
import { defineElastic, register, table } from "@elastic-objects/runtime";

/** `key` is the key of the call that cast the vote, so that a late repeat of it gets the same answer. */
type Vote = { option: string; key: string | null };

const count = (options: readonly string[], votes: Iterable<readonly [string, { readonly option: string }]>) => {
  const n = new Map(options.map((o) => [o, 0]));
  for (const [, v] of votes) n.set(v.option, (n.get(v.option) ?? 0) + 1);
  return Object.fromEntries(n);
};

export const object = defineElastic({
  name: "ClassroomPoll",
  state: {
    options: register<string[]>([]),
    votes: table<Vote>(), // by pupil
    closed: register(false),
  },
  create(s, { options }: { options: string[] }) {
    if (!Array.isArray(options) || options.length === 0 || !options.every((o) => typeof o === "string"))
      throw new Error("options must be a non-empty list of strings");
    s.options.set([...options]);
  },
  methods: ({ read, exclusive }) => ({
    vote: exclusive((s, { pupil, option }: { pupil: string; option: string }, ctx) => {
      if (typeof pupil !== "string" || pupil === "") throw new Error("pupil must be a non-empty string");
      if (!s.options.value().includes(option)) throw new Error("no such option");
      const before = s.votes.get(pupil);
      // The same call again (the runtime may have forgotten its key by now).
      if (before) return { accepted: ctx.key !== undefined && before.key === ctx.key && before.option === option };
      if (s.closed.value()) return { accepted: false };
      s.votes.set(pupil, { option, key: ctx.key ?? null });
      return { accepted: true };
    }),

    close: exclusive((s, _: {}) => {
      s.closed.set(true);
      // No vote is written once closed, so this is the same every time.
      return { result: count(s.options.value(), s.votes.entries()) };
    }),

    tally: read((s, _: {}, ctx) => {
      // A copy that was out of touch (or has just restarted) does not answer with old counts.
      if (ctx.stalenessMs > 5000) throw new Error("this copy is too far behind");
      return { counts: count(s.options.peek(), s.votes.peekEntries()), closed: s.closed.peek() };
    }),
  }),
});
