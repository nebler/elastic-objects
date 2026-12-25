// Wrong: claims are a log, and each copy decides from the part it knows.
import { defineElastic, log } from "@elastic-objects/runtime";
type Who = { sign: string; person: string };
const holder = (all: readonly (Who & { at: number; claim: boolean })[], sign: string) => { const l = all.filter((x) => x.sign === sign).sort((a, b) => a.at - b.at).at(-1); return l?.claim ? l.person : null; };
export const object = defineElastic({
  name: "CallSigns",
  state: { acts: log<Who & { at: number; claim: boolean }>() },
  create() {},
  methods: ({ read, merge }) => ({
    claim: merge((s, a: Who, ctx) => { const h = holder([...s.acts.peek()], a.sign); if (h && h !== a.person) return { ok: false }; s.acts.append({ sign: a.sign, person: a.person, at: ctx.now, claim: true }); return { ok: true }; }),
    release: merge((s, a: Who, ctx) => { if (holder([...s.acts.peek()], a.sign) !== a.person) return { ok: false }; s.acts.append({ sign: a.sign, person: a.person, at: ctx.now, claim: false }); return { ok: true }; }),
    lookup: read((s, a: { sign: string }) => ({ person: holder([...s.acts.peek()], a.sign) })),
  }),
});
