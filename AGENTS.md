# Working in this repo

Elastic objects: one logical stateful object that the platform copies across regions when it gets hot. This is a research prototype. Nothing is deployed, and nothing here should deploy, push or call a paid API unless the user asks.

`llms.txt` is an index of the documents. Read `runtime/README.md` before you write an object or change the runtime, `runtime/CONTRACT.md` for what is promised, and `REVIEW.md` before you claim something is safe.

## Layout

| Path | What it is |
|---|---|
| `runtime/` | The TypeScript runtime. `src/core/` never imports Cloudflare APIs; `src/do.ts` is the Durable Object glue; `src/core/sim.ts` is the deterministic simulator. The public API is `src/index.ts`, `src/cloudflare.ts` and `src/testing.ts` |
| `runtime/examples/` | `ticket-sale.ts`: the reference object. Copy its shape. `quick-start/`: the files that `runtime/README.md` shows |
| `examples/` | A second object (`agent-swarm/`) and a run of the checker over both objects (`lib/`) |
| `demo/` | The flash-sale Worker, load generator and dashboard |
| `adapters/` | Other hosts for the runtime |
| `experiments/` | A Rust prototype, a Python simulation, and limit tests |
| `research/` | Prior art, landscape, implementation notes, agent use cases |
| `blood/` | The ticket kernel in Blood. The compiled `.wasm` is checked in |
| `site/` | The documentation site; chapters are `site/src/content/docs/*.mdx` |

## Commands

There is no root package. Each directory installs on its own, with Node 24. Use `npm ci`. For `adapters/`, follow the README in the adapter.

```sh
# runtime (install this first: the others import it)
cd runtime  && npm ci && npm run typecheck && npm test
cd runtime  && npm run test:sim          # simulator only
cd runtime  && npm run test:workers      # real workerd

# examples
cd examples && npm ci && npm run typecheck && npm test
cd examples && npm run classify          # looks for calls that go wrong when copies run them apart
cd examples && npm run swarm -- --agents 50,500

# demo
cd demo/worker    && npm ci && npm run typecheck
cd demo/dashboard && bun install --frozen-lockfile && bun run build

# site
cd site && npm ci && npm run build

# limit tests (quick harness check, not the full experiments)
cd experiments/limits && npm ci && npm test

# Rust prototype
cd experiments/elastic-prototype && cargo check
```

- To reproduce a failing simulator test, reuse its seed. The same seed gives the same run.
- `SEEDS=150 npm run test:sim` (runtime) and `SEEDS=40 npm test` (examples) run the random tests longer. Do this after any change to `copy.ts`, `leader.ts`, `escrow.ts` or `fields.ts`. Add `-- --testTimeout=60000000`.
- `SEEDS=100 KEEP_GOING=1 npm run stress` (runtime) runs one object with every feature against every fault, and checks it against a sequential model. Run it after any change to `runtime/src/core`. It takes about a second per seed; `FROM=n` picks the first seed, and a failure names its own.
- `npm run mutants` (runtime) breaks the core on purpose, one mechanism at a time, and checks that the stress harness notices. Run it after a change to the harness (`test/stress/`), and `npm run mutants -- --all` before you claim that a round of changes is safe. If a mutant no longer applies because you changed its code, rewrite it. If you add a mechanism, add a mutant without it. Never make a survivor go away by adding a one-off test: teach the harness the schedule or the check that it lacks, or explain the survivor in `mutants/known.mjs`.
- `npm run test:workers` prints many `uncaught exception ... test crash` lines. They are deliberate; read the summary at the end. If its crash test misses its count, the machine was probably busy: run it again.
- `npm run dev` in `demo/worker` serves on port 8787 and keeps running. Stop what you start.
- `wrangler dev` reloads when a runtime file changes, and that resets in-memory objects. Do not edit `runtime/` during a benchmark.

## Invariants

A change that breaks one of these is wrong, even if the tests pass.

1. **A token is in one place.** Each unit of a quantity is in the pool, in one share, being returned, or spent. Only the leader issues serials. Never put a returned token back in a share: the reply may be lost after the leader took it (`REVIEW.md`, finding 1).
2. **One live leader per object.** A sealed leader only forwards. If a handoff step fails, keep the gate closed and retry; do not reopen it.
3. **Every field's `join` (`fields.ts`) is commutative, associative and idempotent**, and keeps no reference to mutable parts of `from`.
4. **Deltas carry totals, not increments.** `{[writer]: n + 1}`, never `+1`. Only the writer itself writes its slot.
5. **After an ambiguous failure only reads and calls with an idempotency key are retried.** A thrown call may have run. The retry of a keyed call goes to the leader, without `first`. A copy that forwards a call with `first` promises, durably, never to run it: the same message may arrive again. `overloaded` and `retired` mean that this attempt did not run.
6. **Methods are synchronous and may run again.** An `await` inside one breaks its atomicity and, for exclusive ones, the total order. A run that lacks units is thrown away and repeated, so nothing may leave a run except through its delta and its till.
7. **Recovery can fail and run again on the same node.** `recover()` and `Journal.load()` start from nothing each time, and nothing is served before one has succeeded.
8. **State from a peer goes through `schema.adopt` with the peer's signature**, never straight into `join`. A node joins nothing from a newer version than its own.
9. **`ran: "no"` is a promise.** Return it only if the op did not run and never will. Callers repeat such a call. If an earlier attempt of the same call may have run, the answer is `unknown`. About a key that may have been sent before, only the leader can say `no`, after it has looked (`sure`).
10. **A key outlives every repeat.** A `KeyTable` drops nothing younger than `keepKeysMs`. If there is no room, refuse the call before it runs.
11. **A compacted state replaces, it is never joined.** Only the leader compacts, with an empty log afterwards, and a finished copy's messages are ignored (`Leader.compact`).
12. **The core stays deterministic.** Use the injected `Clock` and `Rand`. No `Date.now()`, `Math.random()` or `setTimeout` in the core or in object methods; use `ctx.now`.

## Classifying a method

Start from the state. Pick a field for each thing the object knows:

- a fixed amount that is used up (tickets, cents, slots), where units are interchangeable → `quantity`
- something many callers add to, in any order → `counter`, `max`, `set`, `log`, or `each` of them per key
- something with one current value that callers replace or compete for → `register`, `table`

Then ask in this order and stop at the first yes.

1. **Does the method leave the state alone?** → `read`. It may see old data. If the caller cannot accept that, it is `exclusive`.
2. **Does it only add, raise, append, take or put, and may whatever it decides from a `peek()` be wrong?** → `merge`.
3. **Otherwise** → `exclusive`. Claims, unique names, compare-and-set, and "close when X" all belong here. If it decides from what merges wrote (votes, sales, heartbeats), add `sees: "acknowledged"`, or allow for the lag. `SwarmBoard` allows for it: its 30 s lease is far longer than the gossip delay.

The types refuse most wrong answers: a merge has no `set`, and a plain exclusive has no `value()` on what merges write. The word to look for in a review is `peek`. When unsure, choose `exclusive`. It costs latency; a wrong `merge` breaks a rule.

Then add an argument generator, and if you can a `rule`, to `examples/lib/generators.ts`, and run `npm run classify`. It reports the shortest calls that go wrong. It cannot prove that a method is safe.

### Common mistakes

These still compile:

| Mistake | What goes wrong | Do instead |
|---|---|---|
| A merge that checks a `peek()` before it writes ("one per user", "only while open") | Two copies both say yes. `explore` finds it | `exclusive` |
| Counting calls that callers retry (`queue.add(1)`) | A client that repeats the call is counted twice | A key, or a running total with `max` |
| Showing a `peek()` as a fact ("you are the first") | Two callers are told the same | Call it a hint, or `exclusive` |
| `counter` for something that must not go below zero | Overspend | `quantity` |
| Money as floats | Copies can differ in the last digit | Whole cents |
| `quantity()` for cents without `typicalTake` | Copies borrow four cents at a time | `quantity({ typicalTake: 12 })` |
| Taking units and then answering "sorry" for another reason | The units are gone | `put` them back in the same method, or throw |
| `try { s.stock.take(n) } catch` | Nothing is hidden: the run is thrown away and repeated all the same | Test the result for null |
| Side effects or outer variables in a method | It may run more than once | Only use the handles |
| A timestamp or random id in the arguments of a keyed call | The retry is refused: the key covers the arguments | Leave it out, or use `ctx.now` |
| Changing the shape of a row or record | Old rows stay as they are | Accept both shapes, or add a field |
| Leaving out the type of a method's arguments (`(s, { id }) =>`) | They are `any`, at the caller too | Annotate them |
| Expecting something to happen by itself (a refill, an expiry) | An object has no timer | A method that a cron trigger or a caller runs |
| A log or `each` that is never cleaned up | State is copied whole to every copy | `dropWhile`, or rows in a `table` that are deleted |

These were on this list for v1 and are now impossible in an object made with `defineElastic`: a `join` that adds, one counter slot for all copies, "newest wins" with no tie-break, joining a nested map by reference, a `union` whose values differ, a deleted key that comes back, writing to state in place, and trouble with keys such as `__proto__`. `claim` as a merge and `await` in a method do not compile. All of them can still be made inside `runtime/src/core/fields.ts`, and in definitions that use the internal `defineCore`.

## Before you finish

- Run typecheck and tests in every package you touched, and in `examples/` after a runtime change.
- After a change to `runtime/src/core`: `SEEDS=100 npm run stress` and `npm run mutants -- --check`, and a new or rewritten mutant for each mechanism you added or changed. `.github/workflows/runtime.yml` runs a short version of all this on every push.
- `runtime/CONTRACT.md` names a test for every sentence. If you change what is promised, change both.
- Label each number as measured, simulated or modelled, and say on what. Local runs inject the latency and model the CPU.
- Update the README beside the code. If a claim in `site/` changed, update the chapter too.
- Do not hand-edit generated files (`demo/dashboard/dist`, `results/`, `ticket_sale.wasm`).
