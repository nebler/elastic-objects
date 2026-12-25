import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const r = await explore(object, {
  params: {},
  calls: {
    enter: (rand) => ({ person: `p${Math.floor(rand() * 3)}` }),
    draw: () => ({}),
  },
  rule: (s) => {
    const d = s.result.value();
    if (!d) return true;
    const people = new Set(s.people.value());
    return d.entrants.includes(d.winner) && new Set(d.entrants).size === d.entrants.length && d.entrants.every((p) => people.has(p));
  },
});
console.log("ok", r.ok);
console.log(r.report);
console.log(r.notes);
console.log(r.needKey);
