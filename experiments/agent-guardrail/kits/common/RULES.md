# How your object is run

Read this after `TASK.md`. It holds for every task.

- **Three regions:** `us-east`, `eu`, `asia`. A round trip takes 80 ms (us-east–eu), 150 ms (us-east–asia), 210 ms (eu–asia), and 2 ms inside a region. Callers are in all three, many at once. Each calls the object in its own region.
- **Things go wrong.** A message or its answer can be lost, and the sender cannot tell which. A message can arrive up to 5 s late, after the sender has given up on it. All of a region can crash, lose its memory and come back a second or two later with what was on its disk.
- **Callers repeat calls.** Every call that is not marked `(read)` carries a key. A caller who gets no answer sends the same call with the same key again, up to 8 times, and sometimes even after it got an answer. That is still one call: it must not count twice, and should get the same answer. A repeat comes from the same region as the first try. Calls marked `(read)` have no key.
- **No answer is allowed, a wrong answer is not.** If an operation cannot be answered correctly right now, fail it (throw). The caller tries again. But when nothing is wrong, every call must be answered.
- **Latency** is the median on the virtual clock when nothing is wrong, per operation, for callers in each region.
- **Reads** may be up to 5 seconds behind unless the task says otherwise. "When things have calmed down" means: 15 seconds after the last lost message.

## Your work

- Put the whole object in one file, `object.ts`, and export it as `object`. Do not change the kit.
- Answers must have exactly the shape in `TASK.md`.
- `npm run typecheck` must pass at the end.
- Write your own tests in `test.ts` and run them with `npm test`. The test kit:

```ts
import { world } from "KIT";
import { object } from "./object.js";

const w = await world(object, PARAMS, 1 /* seed */);
await w.run(async () => {
  const a = await w.call("asia", "OP", { /* args */ });   // with a key, repeated until answered
  await Promise.all([w.call("eu", "OP", {}), w.call("us-east", "OP", {})]);
  const r = await w.call("eu", "READ", {}, { read: true });
  w.faults = { lose: 0.05, late: 0.03 };                  // from now on
  w.crash("eu", 1000);                                    // down for a second
  await w.sleep(5000);
  console.log(a, r, w.now());                             // virtual ms
});
```

`w.once(region, op, args, { key, first: true })` sends a call only once. Repeat one with `w.call(region, op, args, { key, again: true })`. The same seed gives the same run. See `kit/world.ts`.
