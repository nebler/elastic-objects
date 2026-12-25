import { defineElastic, log, quantity, table } from "@elastic-objects/runtime";

/** Scramble a text, so that a pass cannot be guessed from the passes before it (FNV-1a). */
function scramble(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

export const object = defineElastic({
  name: "Garage",
  state: {
    /** Free spaces. Each copy holds a share and lets cars in without asking anyone. */
    free: quantity(),
    /** Passes given out. Written by the copy that let the car in. */
    given: log<string>(),
    /** Passes used, kept while the pass is still in `given`. */
    used: table<true>(),
  },
  create(s, { spaces }: { spaces: number }) {
    s.free.put(spaces);
  },
  methods: ({ read, merge, exclusive }) => ({
    free: read((s) => ({ spaces: s.free.peek() })),

    enter: merge((s, { plate }: { plate: string }, ctx) => {
      const unit = s.free.take(1);
      if (!unit) return { ok: false as const };
      // The serial makes the pass unique; the rest makes it hard to make one up.
      const pass = `${unit.first}-${scramble(`${unit.first}|${ctx.now}|${ctx.key ?? ""}|${plate}`)}`;
      s.given.append(pass);
      return { ok: true as const, pass };
    }),

    // One at a time on the leader, after it has heard of every car that was let in.
    leave: exclusive({ sees: "acknowledged" }, (s, { pass }: { pass: string }) => {
      const given = s.given.value();
      if (!given.includes(pass) || s.used.get(pass)) return { ok: false };
      s.used.set(pass, true);
      s.free.put(1);
      // Forget old passes that are used up. A pass that is forgotten is refused like a made-up one.
      s.given.dropWhile((p) => s.used.get(p) !== undefined);
      const kept = new Set(s.given.value());
      for (const [p] of s.used.entries()) if (!kept.has(p)) s.used.delete(p);
      return { ok: true };
    }),
  }),
});
