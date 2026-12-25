import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const walkers = ["ann", "bob", "__proto__"];
const r = await explore(object, {
  params: {},
  calls: {
    report: (rand) => ({ walker: walkers[Math.floor(rand() * 3)]!, steps: Math.floor(rand() * 5) * 100 }),
  },
  rule: (s) => [...s.steps.entries()].every(([, m]) => m.value() >= 0 && m.value() <= 400),
});
console.log("ok", r.ok, "\nreport:", r.report, "\nnotes:", r.notes, "\nneedKey:", r.needKey);
