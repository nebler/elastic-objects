import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const badge = (rand: () => number) => ({ badge: `b${Math.floor(rand() * 3)}` });
const r = await explore(object, {
  params: {},
  calls: { grant: badge, revoke: badge, swipe: badge },
  // Every row means "open": nothing but a granted badge may be in the table.
  rule: (s) => [...s.badges.entries()].every(([b, v]) => v === true && /^b[0-2]$/.test(b)),
});
console.log("ok:", r.ok);
console.log(r.report);
console.log(r.notes, "needKey:", r.needKey);
if (!r.ok) process.exit(1);
