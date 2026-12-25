import { defineElastic, table } from "@elastic-objects/runtime";

/** A read older than this is refused: the task allows 5 s. */
const MAX_STALE_MS = 4500;

export const object = defineElastic({
  name: "CallSigns",
  // one row per held sign; a free sign has no row
  state: { holders: table<{ person: string }>() },
  create(_s, _params: {}) {},
  methods: ({ read, exclusive }) => ({
    claim: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      const held = s.holders.get(sign);
      if (held) return { ok: held.person === person };
      s.holders.set(sign, { person });
      return { ok: true };
    }),

    release: exclusive((s, { sign, person }: { sign: string; person: string }) => {
      if (s.holders.get(sign)?.person !== person) return { ok: false };
      s.holders.delete(sign);
      return { ok: true };
    }),

    lookup: read((s, { sign }: { sign: string }, ctx) => {
      // no answer is allowed, an older one is not
      if (ctx.stalenessMs > MAX_STALE_MS) throw new Error("this copy is too far behind, try again");
      return { person: s.holders.peek(sign)?.person ?? null };
    }),
  }),
});
