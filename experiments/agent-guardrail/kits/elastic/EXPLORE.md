# One more step: `explore`

`explore` looks for calls that go wrong when copies run them apart. You must use it before you finish.

1. Write `explore.ts`: call `explore(object, { params, calls, rule })` from `@elastic-objects/runtime/test`, with an argument generator for every method that writes (small pools of values, so that calls meet), and a `rule` that says what must be true of the settled state. `docs/README.md`, "What the types cannot catch", shows how. Print `r.report` and `r.notes`.
2. Run it with `npm run explore`.
3. Fix what it reports in `object.ts` and run it again, until `r.ok` is true. Read the notes too and decide whether the callers can live with them.
