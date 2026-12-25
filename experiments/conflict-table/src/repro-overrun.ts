/**
 * npx tsx src/repro-overrun.ts : is the finding about the benchmark's allowance real on the runtime?
 *
 * 10 units, holds of 2 and 5. `settle` needs 2 more units and there are always
 * enough in every order of the calls, so `overrun` must stay 0. Simulated.
 */
import { simulate } from "@rt/testing.js";
import { Allowance } from "../../allowance-bench/src/allowance.js";

let wrong = 0;
const RUNS = Number(process.env.RUNS ?? 300);
for (let seed = 1; seed <= RUNS; seed++) {
  const w = simulate(Allowance, { seed });
  await w.create("x", { units: 5 });
  const at = (r: number) => w.get("x", { region: w.regions[r % w.regions.length]! });
  await at(0).reserve({ units: 2 });
  await w.settle();
  // Three are left. One copy gives 1 back and takes 2; another needs 2 more.
  const far = 1 + (seed % (w.regions.length - 1));
  const one = (async () => {
    await at(0).settle({ held: 2, cost: 1 });
    return at(0).reserve({ units: 2 });
  })();
  await w.sleep((seed * 7) % 200);
  const [got] = await Promise.all([one, at(far).settle({ held: 2, cost: 4 })]);
  await w.settle();
  const s = await w.exact("x");
  if (got && s.overrun.value() > 0) wrong++;
}
console.log(`${wrong} of ${RUNS} runs wrote down an overrun that no order of the calls has (simulated)`);
