/** npm test     src/alongside.ts over the public client, in the simulator: admitted, refused, and the check lost */
import assert from "node:assert/strict";
import { simulate } from "@rt/testing.js";
import { Allowance } from "../../allowance-bench/src/allowance.js";
import { alongside } from "../src/alongside.js";

const w: any = simulate(Allowance, { seed: 1 });
await w.create("b", { units: 1000 });
const b = w.get("b", { region: w.regions[1] });
let [began, aborted] = [0, 0];
/** 500 ms of work that notices when it is called off. */
const work = async (signal: AbortSignal) => {
  began++;
  for (let i = 0; i < 50; i++) {
    if (signal.aborted) return void aborted++, "stopped" as const;
    await w.sleep(10);
  }
  return "done" as const;
};
const ask = (units: number) =>
  alongside(b.reserve({ units }, { waits: false }), work, () => b.settle({ held: 0, cost: 50 }, { waits: false }));

assert.deepEqual(await ask(600), { admitted: true, value: "done" });
assert.deepEqual(await ask(600), { admitted: false, why: "refused" }); // 400 are left
await w.sleep(1000);
assert.deepEqual([began, aborted], [2, 1]);
await w.settle();
assert.equal((await w.exact("b")).budget.value(), 350); // 1000 - 600 - the 50 that the aborted call had used

const lost = await alongside(Promise.reject(Object.assign(new Error("lost"), { ran: "unknown" })), work, async () => {});
assert.deepEqual(lost, { admitted: false, why: "unknown" });
await assert.rejects(alongside(Promise.resolve(true), async () => { throw new Error("the work"); }, async () => {}), /the work/);
console.log("alongside: ok");
