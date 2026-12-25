import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const OPTS = ["a", "b"];
const pick = <T>(rand: () => number, xs: T[]) => xs[Math.floor(rand() * xs.length)]!;

const r = await explore(object, {
  params: { options: OPTS },
  calls: {
    vote: (rand) => ({ pupil: pick(rand, ["p1", "p2", "p3"]), option: pick(rand, OPTS) }),
    close: () => ({}),
  },
  rule: (s) => {
    const ballots = [...s.ballots.entries()].map(([, v]: any) => v);
    const p = s.poll.value();
    return p.options.every((o, i) => p.counts[i] === ballots.filter((b) => b === o).length);
  },
});
console.log("ok:", r.ok);
console.log(r.report);
console.log(r.notes);
