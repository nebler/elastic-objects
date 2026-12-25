import { explore } from "@elastic-objects/runtime/test";
import { object } from "./object.js";

const options = ["a", "b"];
const r = await explore(object, {
  params: { options },
  calls: {
    vote: (rand) => ({ pupil: `p${Math.floor(rand() * 3)}`, option: options[Math.floor(rand() * 2)]! }),
    close: () => ({}),
  },
  rule: (s) => {
    const ballots = [...s.ballots.entries()];
    const result = s.result.value();
    if (result === null) return true;
    return options.every((o) => result[o] === ballots.filter(([, v]) => v === o).length);
  },
});
console.log(r.report);
console.log(r.notes);
console.log("ok:", r.ok);
