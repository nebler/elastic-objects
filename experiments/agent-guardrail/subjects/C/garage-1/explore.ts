import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

// A pass is made by `enter`, so real ones cannot be listed in advance. A few
// made-up ones are given to `leave`, and the rule is about the settled state.
const r = await explore(object, {
  params: { spaces: 3 },
  calls: {
    enter: (rand) => ({ plate: `car${Math.floor(rand() * 3)}` }),
    leave: (rand) => ({ pass: `${Math.floor(rand() * 5)}-nope` }),
  },
  rule: (s) => {
    const issued = [...s.issued.value()];
    const inside = issued.filter((p) => !s.used.get(p)).length;
    const serials = new Set(issued.map((p) => p.split("-")[0]));
    return inside <= 3 && s.room.value() === 3 - inside && serials.size === issued.length;
  },
});
console.log("ok:", r.ok);
console.log("report:", r.report);
console.log("notes:", r.notes);
console.log("needKey:", r.needKey);
