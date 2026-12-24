# Working in this repo

Elastic objects: one logical stateful object that the platform copies across regions when it gets hot. This is a research prototype. Nothing is deployed, and nothing here should deploy, push or call a paid API unless the user asks.

`llms.txt` is an index of the documents. Read `runtime/README.md` before you change the runtime, and `REVIEW.md` before you claim something is safe.

## Layout

| Path | What it is |
|---|---|
| `runtime/` | The TypeScript runtime. `src/core/` never imports Cloudflare APIs; `src/do.ts` is the Durable Object glue; `src/core/sim.ts` is the deterministic simulator |
| `runtime/examples/ticket-sale.ts` | The reference object. Copy its shape |
| `examples/` | A second object (`agent-swarm/`) and the method checker (`lib/classify.ts`) |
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
cd examples && npm run classify          # checks every method's class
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
- `SEEDS=150 npm run test:sim` (runtime) and `SEEDS=40 npm test` (examples) run the random tests longer. Do this after any change to `copy.ts`, `leader.ts` or `escrow.ts`.
- `SEEDS=50 KEEP_GOING=1 npx vitest run --project sim test/stress --testTimeout=60000000` (runtime) mixes every feature. Run it after a change to keys, versions, the journal or the lifecycle. It takes 3 to 20 s per seed; `FROM=n` picks the first seed.
- `npm run test:workers` prints many `uncaught exception ... test crash` lines. They are deliberate; read the summary at the end. If its crash test misses its count, the machine was probably busy: run it again.
- `npm run dev` in `demo/worker` serves on port 8787 and keeps running. Stop what you start.
- `wrangler dev` reloads when a runtime file changes, and that resets in-memory objects. Do not edit `runtime/` during a benchmark.

## Invariants

A change that breaks one of these is wrong, even if the tests pass.

1. **A token is in one place.** Each escrow token is in the pool, in one share, being returned, or spent. Never put a returned token back in a share: the reply may be lost after the leader took it (`REVIEW.md`, finding 1).
2. **One live leader per object.** A sealed leader only forwards. If a handoff step fails, keep the gate closed and retry; do not reopen it.
3. **`join` is commutative, associative and idempotent**, and keeps no reference to mutable parts of `from`.
4. **Deltas carry totals, not increments.** `{[replica]: n + 1}`, never `+1`.
5. **After an ambiguous failure only reads are retried.** A thrown call may have run. `overloaded` and `retired` mean that it did not.
6. **Exclusive functions are synchronous.** An `await` inside one breaks the total order.
7. **Recovery can fail and run again on the same node.** `recover()` and `Journal.load()` start from nothing each time, and nothing is served before one has succeeded.
8. **State from a peer goes through `schema.adopt` with the peer's signature**, never straight into `join`. A node joins nothing from a newer version than its own.
9. **`ran: "no"` is a promise.** Return it only if the op did not run and never will. Callers repeat such a call.
10. **The core stays deterministic.** Use the injected `Clock` and `Rand`. No `Date.now()`, `Math.random()` or `setTimeout` in the core or in object methods; use `ctx.now`.

## Classifying a method

Ask in this order and stop at the first yes.

1. **Does it leave the state alone?** → `read`. It may see old data. If the caller cannot accept that, it is `exclusive`.
2. **Must it hand out or use up part of a fixed amount** (tickets, cents, slots), where the units are interchangeable? → `escrow`.
3. **If two copies run it at once without seeing each other, is the joined state the same as running them in either order, and does the caller need no answer that depends on the other call?** → `merge`.
4. **Otherwise** → `exclusive`. Claims, unique names, compare-and-set, and "close when X" all belong here.

When unsure, choose `exclusive`. It costs latency; a wrong `merge` loses data.

If an `exclusive` method decides from state that merges or escrow ops wrote, the leader's view lags behind the copies. List it in the object's `fresh` array, which makes the leader collect every copy's updates first, or allow for the lag. `SwarmBoard` allows for it: its 30 s lease is far longer than the gossip delay.

Then add an argument generator to `examples/lib/generators.ts` and run `npm run classify`. It reports a counterexample if a method declared `merge` does not commute. It cannot prove that a method is safe.

### Common mistakes

| Mistake | What goes wrong | Do instead |
|---|---|---|
| A `join` that adds (`a.n + b.n`) | A repeated delta counts twice | Max of per-writer totals, summed on read |
| One counter slot for all copies (`n: s.n + 1`) | Updates are lost, though `join` passes every law | A slot per `ctx.replica`, or per caller if the caller sends its own total |
| "Newest timestamp wins" with no tie-break | Copies disagree on a tie | Break ties on a second field, or let only the leader write it |
| Treating an idempotent delta as an idempotent call | A client that retries `TicketSale.join` is counted twice | Have the caller send a running total or an operation id |
| `into[k] = from[k]` on a nested map | Two states share one object, and one changes the other | Copy the inner map; see `SwarmBoard`'s `join` |
| `lattice.union` on values that can differ | The first value seen wins, so copies disagree | Put what differs in the key, or keep a set of values |
| Deleting a key | It comes back with the next delta | A status or tombstone that only moves forward |
| `claim` as a merge | Both callers are told they won | `exclusive` |
| A balance check in a merge (`if (balance > 0)`) | Overspend | `escrow` |
| Money as floats, or tiny units | Escrow counts whole tokens, and builds an array of every token spent | Whole cents. Avoid taking thousands of tokens at once |

## Before you finish

- Run typecheck and tests in every package you touched, and in `examples/` after a runtime change.
- Label each number as measured, simulated or modelled, and say on what. Local runs inject the latency and model the CPU.
- Update the README beside the code. If a claim in `site/` changed, update the chapter too.
- Do not hand-edit generated files (`demo/dashboard/dist`, `results/`, `ticket_sale.wasm`).
