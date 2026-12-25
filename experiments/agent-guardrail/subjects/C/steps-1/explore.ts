import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const walker = (rand: () => number) => `w${Math.floor(rand() * 3)}`;
const sent = [0, 100, 200, 300];
const r = await explore(object, {
  params: {},
  calls: { report: (rand) => ({ walker: walker(rand), steps: sent[Math.floor(rand() * sent.length)]! }) },
  rule: (s) => [...s.standings.entries()].every(([, v]) => sent.includes(v.value())),
});
console.log("ok:", r.ok);
console.log("report:", r.report);
console.log("notes:", r.notes);
console.log("needKey:", r.needKey);
