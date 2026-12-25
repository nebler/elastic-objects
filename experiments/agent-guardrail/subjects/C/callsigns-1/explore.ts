import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const pick = <T>(rand: () => number, xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
const args = (rand: () => number) => ({ sign: pick(rand, ["A", "B"]), person: pick(rand, ["ann", "bob"]) });

const r = await explore(object, {
  params: {},
  calls: { claim: args, release: args },
  // every held sign has exactly one named holder
  rule: (s) => [...s.holders.entries()].every(([, row]) => row.person === "ann" || row.person === "bob"),
});
console.log("ok:", r.ok);
console.log("report:", r.report);
console.log("notes:", r.notes);
if (!r.ok) process.exit(1);
