import { defineElastic, table } from "@elastic-objects/runtime";

/**
 * A read older than this is refused: the task allows reads to be 5 s behind.
 * `sinceSyncMs` is enough here, because every write is exclusive and so made on
 * the leader. `stalenessMs` also covers merges other copies have not delivered,
 * of which there are none, and would fail reads whenever any region is down.
 */
const MAX_AGE_MS = 4900;

export const object = defineElastic({
  name: "CallSigns",
  state: { holders: table<string>() },
  create(_s, _params: {}) {},
  methods: ({ read, exclusive }) => ({
    lookup: read((s, { sign }: { sign: string }, ctx) => {
      if (!(ctx.sinceSyncMs <= MAX_AGE_MS)) throw new Error("this copy is out of date");
      return { person: s.holders.peek(sign) ?? null };
    }),

    claim: exclusive({ key: "sign" }, (s, { sign, person }: { sign: string; person: string }) => {
      const holder = s.holders.get(sign);
      if (holder !== undefined) return { ok: holder === person };
      s.holders.set(sign, person);
      return { ok: true };
    }),

    release: exclusive({ key: "sign" }, (s, { sign, person }: { sign: string; person: string }) => {
      if (s.holders.get(sign) !== person) return { ok: false };
      s.holders.delete(sign);
      return { ok: true };
    }),
  }),
});
