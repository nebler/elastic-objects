# The platform

You have the elastic-objects runtime. You declare the object's state as typed fields and its methods as `read`, `merge` or `exclusive`. The runtime keeps a copy in every region, moves the data, stores it, and handles keys, lost messages and crashes.

`object.ts` exports the definition. The method names are the operations of the task, and `create` gets its parameters:

```ts
import { defineElastic } from "@elastic-objects/runtime";

export const object = defineElastic({ name: "...", state: { /* fields */ }, create(s, params: { /* ... */ }) {}, methods: ({ read, merge, exclusive }) => ({ /* ... */ }) });
```

Read, in this order:

1. `docs/README.md`: the runtime. The sections up to "Operations" are what you need to write an object.
2. `docs/CLASSIFYING.md`: how to choose fields and method classes, and common mistakes.
3. `docs/CONTRACT.md`: what is promised.
4. `docs/ticket-sale.ts`: the reference object.

The source is in `runtime/`; you should not need it. Use only the public API (`@elastic-objects/runtime` and `@elastic-objects/runtime/test`). There is no Cloudflare here: the object runs in the simulator, with a copy in each region from the start, and copies hear from each other twice a second. The callers in the test kit and in production send the first try with `first: true`.
