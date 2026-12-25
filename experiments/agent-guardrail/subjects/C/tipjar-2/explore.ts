import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const r = await explore(object, {
  params: {},
  calls: {
    tip: (rand) => ({ cents: 1 + Math.floor(rand() * 3) }),
    payout: () => ({}),
  },
  rule: (s) => s.paid.value() >= 0 && s.paid.value() <= s.tipped.value(),
});
console.log("ok", r.ok);
console.log(r.report);
console.log(r.notes);
