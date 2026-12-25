import { defineElastic, table } from "@elastic-objects/runtime";

/** Reads may be this far behind (RULES.md). */
const MAX_STALE_MS = 5000;

export const object = defineElastic({
  name: "CallSigns",
  /** sign -> holder. A free sign has no row. */
  state: { holders: table<string>() },
  create(_s, _: {}) {},
  methods: ({ read, exclusive }) => ({
    claim: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      const holder = s.holders.get(sign);
      if (holder === undefined) {
        s.holders.set(sign, person);
        return { ok: true };
      }
      return { ok: holder === person };
    }),

    release: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      if (s.holders.get(sign) !== person) return { ok: false };
      s.holders.delete(sign);
      return { ok: true };
    }),

    lookup: read((s, { sign }: { sign: string }, ctx) => {
      // A copy that is cut off can fall further behind than a read may be: fail rather than answer.
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind");
      return { person: s.holders.peek(sign) ?? null };
    }),
  }),
});
