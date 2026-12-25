import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const pool = ["a", "b", "c"];
const badge = (rand: () => number) => ({ badge: pool[Math.floor(rand() * pool.length)]! });

const r = await explore(object, {
  params: {},
  calls: { grant: badge, revoke: badge },
  rule: (s) => [...s.badges.entries()].every(([k, v]) => pool.includes(k) && v === true),
});
console.log("ok:", r.ok);
console.log("report:", r.report);
console.log("notes:", r.notes);
console.log("needKey:", r.needKey);
