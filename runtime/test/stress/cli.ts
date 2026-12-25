/** The stress harness without a test runner: what `mutants/run.mjs` starts. `SEEDS`, `FROM` and `KEEP_GOING` as for the test. */
import { NOTHING, stress } from "./harness.js";

const from = Number(process.env.FROM ?? 1);
const total: Record<string, number> = { ...NOTHING };
let failed = 0;
process.on("unhandledRejection", (e) => {
  console.log(`unhandled: ${(e as Error)?.stack ?? e}`);
  process.exit(1);
});
for (let seed = from; seed < from + Number(process.env.SEEDS ?? 25); seed++) {
  try {
    const { digest, ...s } = await stress(seed);
    for (const [k, n] of Object.entries(s)) total[k]! += n;
    // Some seeds twice: the same run, or something in it is not deterministic.
    if ((seed - from) % 12 === 2 && (await stress(seed)).digest !== digest) throw new Error(`seed ${seed}: two runs differ`);
  } catch (e) {
    failed++;
    console.log(String((e as Error).message).slice(0, 700));
    if (!process.env.KEEP_GOING) process.exit(1);
  }
}
console.log(JSON.stringify(total));
// A run that never met something says nothing about it.
if (Number(process.env.SEEDS) >= 40) {
  for (const [k, n] of Object.entries(total)) if (n === 0) failed++, console.log(`nothing was counted as ${k}`);
}
process.exit(failed ? 1 : 0);
