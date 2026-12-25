/** npm run sensitivity: does the answer depend on how cheap I made a move, or on the stream? `both`, seed 1. */
import { LOADS } from "../../atlas/src/drive.js";
import { WORKLOADS } from "../../atlas/src/workloads.js";
import { type Options, RULE, Single } from "./controls.js";
import { run, words } from "./systems.js";

const SETS: Record<string, Partial<Options>> = {
  "as in the bench": {},
  "a pause 1 s longer": { extraPauseMs: 1000 },
  "a pause 5 s longer": { extraPauseMs: 5000 },
  "new home takes 5 s to start": { startMs: 5000 },
  "state travels at 1 MB/s": { bytesPerMs: 1000 },
  "stream every 0.5 s": { streamMs: 500 },
};
const l = LOADS[1]!;
for (const w of WORKLOADS.filter((w) => ["auction", "promo code", "game economy"].includes(w.name)))
  for (const [name, o] of Object.entries(SETS)) {
    const r = await run(w, l, name, 1, new Single(1, w, l, { move: RULE, copies: 1, ...o }), false);
    console.log(words(r).replace(/ [\d.]+s( \{.*\})?$/, "$1"));
  }
