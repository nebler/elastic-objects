import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const names = ["ann", "bo", "cy"];
const r = await explore(object, {
  params: {},
  calls: {
    enter: (rand) => ({ person: names[Math.floor(rand() * names.length)]! }),
    draw: () => ({}),
  },
  rule: (s) => {
    const d = s.result.value();
    if (!d) return true;
    const all = s.entries.value();
    return (
      d.entrants.includes(d.winner) &&
      new Set(d.entrants).size === d.entrants.length &&
      d.entrants.every((n) => [...all].includes(n))
    );
  },
});
console.log("ok:", r.ok);
console.log("report:", r.report);
console.log("notes:", r.notes);
console.log("needKey:", r.needKey);
