import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const pick = <T>(rand: () => number, v: T[]) => v[Math.floor(rand() * v.length)]!;
const r = await explore(object, {
  params: { flour: 600, eggs: 8 },
  calls: {
    bake: (rand) => ({ flour: pick(rand, [50, 300]), eggs: pick(rand, [1, 4]) }),
    deliver: (rand) => ({ flour: pick(rand, [0, 300]), eggs: pick(rand, [0, 4]) }),
  },
  rule: (s) => s.flour.value() >= 0 && s.eggs.value() >= 0,
});
console.log("ok", r.ok);
console.log(r.report);
console.log(r.notes.slice(0, 5));
console.log("needKey", r.needKey);
