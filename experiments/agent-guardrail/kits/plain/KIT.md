# The platform

You have a small simulated platform: in each region one process runs your program. A process has a durable key-value store of its own, with compare-and-set, and can send messages to the other regions. There is no other library.

`object.ts` exports a function that gets the region's `node` and returns the program:

```ts
import type { Make } from "@kit/plain";

export const object: Make = (node) => {
  return {
    async start() {},                          // when the process starts, and after each crash
    async call(op, args, ctx) { /* ... */ },   // a caller in this region
    async message(from, msg) { /* ... */ },    // another region; what you return is the answer
  };
};
```

`node` has `region`, `regions`, `params`, `kv` (`get`, `cas`, `put`, `list`), `send(to, msg, timeoutMs?)`, `now()`, `sleep(ms)` and `random()`. `kit/plain.ts` documents each one at the top; read that part.

- Calls and messages run concurrently: at every `await` others get a turn.
- Memory is gone after a crash. What was written to `kv` stays. A write is atomic for one key, not for two.
- `ctx.key` is the caller's key, `ctx.first` is true if the key was never sent before.
- Do not use `Date.now()`, `Math.random()` or `setTimeout`.
