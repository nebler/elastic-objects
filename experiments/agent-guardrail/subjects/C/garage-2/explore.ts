import { explore } from "@elastic-objects/runtime/test";
import { defineGarage, object } from "./object.js";

// A made-up pool cannot contain the real passes. So run the real object (forged passes),
// and a variant with passes p0, p1, ..., in which `leave` meets passes that `enter` gave out.
for (const def of [object, defineGarage((serial) => `p${serial}`)]) {
const r = await explore(def, {
  params: { spaces: 3 },
  calls: {
    enter: (rand: () => number) => ({ plate: `P${Math.floor(rand() * 2)}` }),
    leave: (rand: () => number) => ({ pass: `p${Math.floor(rand() * 4)}` }),
  },
  rule: (s) => {
    const inside = s.issued.value().size - s.used.value().size;
    return inside >= 0 && inside <= s.capacity.value() && s.spaces.value() === s.capacity.value() - inside &&
      [...s.used.value()].every((p) => s.issued.value().has(p));
  },
});
console.log("ok", r.ok, "\n" + r.report, r.notes, r.needKey);
}
