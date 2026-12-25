/**
 * Parking garage.
 *
 *  - spaces (quantity) free spaces: never goes below zero, so never more cars than spaces
 *  - issued (set)      every pass ever given out
 *  - used   (set)      every pass that has opened the exit
 *
 * enter is a merge: a copy takes a space from its own share and answers at once.
 * leave is exclusive (one at a time, so a pass works once) and sees every
 * acknowledged write (so it knows a pass that was given out a moment ago).
 */
import { defineElastic, quantity, register, set } from "@elastic-objects/runtime";

/** FNV-1a. Makes a pass hard to guess from another one: the serial alone is not. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

type PassFor = (serial: number, key: string | undefined, now: number) => string;

/** The serial makes a pass unique; the hash of the caller's key is what a forger does not know. */
const secretPass: PassFor = (serial, key, now) => `p${serial}-${hash(`${key}/${now}/${serial}`)}`;

/** `passFor` lets explore.ts use passes that it can name. */
export const defineGarage = (passFor: PassFor = secretPass) => defineElastic({
  name: "Garage",
  state: { spaces: quantity(), capacity: register(0), issued: set<string>(), used: set<string>() },
  create(s, { spaces }: { spaces: number }) {
    s.spaces.put(spaces);
    s.capacity.set(spaces);
  },
  methods: ({ read, merge, exclusive }) => ({
    enter: merge((s, _: { plate: string }, ctx) => {
      const space = s.spaces.take(1);
      if (!space) return { ok: false } as const;
      const pass = passFor(space.first, ctx.key, ctx.now);
      s.issued.add(pass);
      return { ok: true, pass } as const;
    }),

    leave: exclusive({ sees: "acknowledged" }, (s, { pass }: { pass: string }) => {
      if (!s.issued.peekHas(pass) || s.used.peekHas(pass)) return { ok: false };
      s.used.add(pass);
      s.spaces.put(1);
      return { ok: true };
    }),

    free: read((s, _: {}) => {
      const capacity = s.capacity.peek();
      const inside = s.issued.peekSize() - s.used.peekSize();
      return { spaces: Math.min(capacity, Math.max(0, capacity - inside)) };
    }),
  }),
});

export const object = defineGarage();
