import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const pick = (rand: () => number, xs: string[]) => xs[Math.floor(rand() * xs.length)]!;
const args = (rand: () => number) => ({ sign: pick(rand, ["A", "B"]), person: pick(rand, ["p", "q", "r"]) });

const r = await explore(object, {
  params: {},
  calls: { claim: args, release: args },
  rule: (s) => [...s.holders.entries()].every(([, person]) => ["p", "q", "r"].includes(person)),
});
console.log(r.ok, r.report, r.notes);
