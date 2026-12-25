/**
 * Parking garage.
 *
 * - spaces: the free spaces, as a quantity. `enter` takes one from the share of
 *   the nearest copy, so it can never be oversold and seldom waits.
 * - issued / used: the passes given out and the passes spent. Both only grow.
 *   `leave` is exclusive and sees every acknowledged `enter`, so one pass opens
 *   the gate once, at any exit, also right after it was given out.
 */
import { defineElastic, quantity, register, set } from "@elastic-objects/runtime";

/** FNV-1a. Makes a pass hard to make up from its serial number alone. */
function mix(text: string, seed: number): string {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

export const object = defineElastic({
  name: "ParkingGarage",
  state: {
    spaces: quantity(),
    total: register(0),
    issued: set<string>(),
    used: set<string>(),
  },
  create(s, { spaces }: { spaces: number }) {
    s.spaces.put(spaces);
    s.total.set(spaces);
  },
  methods: ({ read, merge, exclusive }) => ({
    enter: merge((s, { plate }: { plate: string }, ctx) => {
      const space = s.spaces.take(1);
      if (!space) return { ok: false as const };
      // The serial makes the pass unique; the rest makes it hard to guess.
      const source = JSON.stringify([space.first, ctx.key, ctx.now, plate]);
      const pass = `${space.first}-${mix(source, 1)}${mix(source, 2)}`;
      s.issued.add(pass);
      return { ok: true as const, pass };
    }),

    leave: exclusive({ sees: "acknowledged" }, (s, { pass }: { pass: string }) => {
      if (!s.issued.peekHas(pass) || s.used.peekHas(pass)) return { ok: false };
      s.used.add(pass);
      s.spaces.put(1);
      return { ok: true };
    }),

    // Counted from the passes, not from the shares: a copy knows only its own share.
    free: read((s) => {
      const total = s.total.peek();
      const inside = s.issued.peekSize() - s.used.peekSize();
      return { spaces: Math.max(0, Math.min(total, total - inside)) };
    }),
  }),
});
