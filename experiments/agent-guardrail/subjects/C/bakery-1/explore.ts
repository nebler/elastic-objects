import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const pick = <T>(rand: () => number, xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
const r = await explore(object, {
  params: { flour: 600, eggs: 9 },
  calls: {
    bake: (rand) => ({ flour: pick(rand, [100, 300]), eggs: pick(rand, [1, 4]) }),
    deliver: (rand) => pick(rand, [{ flour: 100, eggs: 0 }, { flour: 0, eggs: 2 }, { flour: 300, eggs: 4 }]),
  },
  rule: (s) => s.flour.value() >= 0 && s.eggs.value() >= 0,
});
console.log(r.ok, r.report, r.notes);
