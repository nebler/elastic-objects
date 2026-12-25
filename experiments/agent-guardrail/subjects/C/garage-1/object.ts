/**
 * Parking garage.
 *
 *  - room   one unit per free space. A car inside has one unit spent.
 *  - issued every pass ever given out (added by the copy that let the car in)
 *  - used   passes that have opened the exit (written only at the leader)
 */
import { defineElastic, quantity, set, table } from "@elastic-objects/runtime";

/** FNV-1a. Only makes a pass hard to make up by accident; it is not a signature. */
function hash(text: string, seed: number): string {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

export const object = defineElastic({
  name: "Garage",
  state: {
    room: quantity(),
    issued: set<string>(),
    used: table<true>(),
  },
  create(s, { spaces }: { spaces: number }) {
    s.room.put(spaces);
  },
  methods: ({ read, merge, exclusive }) => ({
    // Local: the copy takes a space from its own share. A share cannot be spent twice.
    enter: merge((s, { plate }: { plate: string }, ctx) => {
      const space = s.room.take(1);
      if (!space) return { ok: false } as const;
      // The serial is never given out again, so no two cars get the same pass.
      const secret = `${space.first}|${plate}|${ctx.key ?? ""}|${ctx.now}`;
      const pass = `${space.first}-${hash(secret, 1)}${hash(secret, 2)}`;
      s.issued.add(pass);
      return { ok: true, pass } as const;
    }),

    // At the leader, and only after it has every acknowledged `enter`: a car may
    // drive to an exit in another region before gossip has carried its pass there.
    leave: exclusive({ sees: "acknowledged" }, (s, { pass }: { pass: string }) => {
      if (!s.issued.peekHas(pass) || s.used.get(pass)) return { ok: false };
      s.used.set(pass, true);
      s.room.put(1);
      return { ok: true };
    }),

    free: read((s, _: unknown) => ({ spaces: s.room.peek() })),
  }),
});
