/**
 * node --expose-gc --import tsx src/z3-stability.ts [times]      GC=1 for the package as it comes
 *
 * The same kind of question about plain numbers, whose answer is always "unsat",
 * over and over, with garbage collected while the solver works. Prints how
 * often the solver said something else, unless it crashes.
 */
import { Z, and, api, emptyInts, not, num } from "./smt/fields.js";

const times = Number(process.argv[2] ?? 500);
const z = new Z.Solver();
let wrong = 0;
for (let i = 0; i < times; i++) {
  const map = (ks: number[]) => ks.reduce((m, k) => m.store(num(k), num(k + i)), emptyInts());
  z.push();
  z.add(not(and(map([1, 2, 3]).eq(map([3, 1, 2])), Z.If(num(i).ge(0), map([5, 6]), map([7])).eq(map([6, 5])))));
  const answer = z.check();
  await new Promise((go) => setImmediate(go));
  (globalThis as { gc?: () => void }).gc?.();
  if ((await answer) !== "unsat") wrong++;
  z.pop();
}
console.log(`${times} questions, ${wrong} wrong answers`);
api.em.PThread.terminateAllThreads();
process.exit(0);
