# Notes on the v2 API

`reviews/api-and-primitive.md` §3 and `reviews/api-sketch/` were the specification. This file lists where the implementation differs, and why.

## What happened to v1

The package no longer exports it. Its shape survives inside as `ElasticDef` (`src/core/define.ts`): a state with a `join`, and methods in three classes. `defineElastic` compiles typed fields into one, and the engine knows nothing else. `defineCore` still builds one from a hand-written `join`. Only the runtime's own tests and `experiments/limits` use it, to give the engine objects that the typed API refuses, such as wrong joins and wrong merges. `lattice` and `sequence` are internal too.

The fourth method class is gone from the engine as well. A method that takes units is a merge (or an exclusive) that uses a till.

## Differences from the sketch

| Sketch | Here | Why |
|---|---|---|
| Everything in one entry point | Definitions in the main entry, `/cloudflare` for hosting and calling, `/test` for the kit | `do.ts` imports `cloudflare:workers`. A unit test in Node could not have loaded a definition otherwise |
| `{ key, retry }`: a reused key without `retry` is a gap | `{ key, first }` | The round 2 core already had `first`, and its default is safe: forgetting the flag costs time, not correctness |
| A key on every call, made by the client | A key only if the caller passes one. `ctx.key` instead of `ctx.callId` | Keys are stored with the state and limited to 20,000. The router retries keyed calls itself (the lead's decision), so a caller who wants that passes a key |
| `sees: "everything"` holds all merges until the method is done | Not built; it does not compile | It needs copies to block. The review lists it under "can wait" |
| `session(id, { token })` | Not built | Additive. Also "can wait" |
| `ReadCtx.sinceSyncMs` only | `stalenessMs` too | Round 2 made it an honest bound, and the demo's HTTP contract has it |
| `put(n)` commutes, so any copy can use the units | The units exist once the leader has heard of the put: at once on the same copy (it reports the put before it borrows), after the next gossip elsewhere | Only one node may hand out serials, or two units could share one |
| `put(n)` with `n` positive | 0 is allowed | "Nothing to refund" is a normal case, and each caller would need an `if` |
| `each(field)` takes any field | counter, max, set, log, each | A register per key is a `table`. A quantity per key would need a pool per key, made at run time by any copy |
| `Family.peekEntries()` only | also `entries()` where the method sees everything | The naming rule asks for an exact form |
| `set` and `log` have only `peek()` | also `peekSize()`, `peekHas()` | `peek()` builds the whole collection. Asking for its size should not |
| `max()` | `max(floor = 0)` | `peek()` of a field nobody has raised must return something |
| `simulate().exact(id)` returns a method view | a read-only view (`value()`, `get()`, `entries()`), also used by `rule` and `audit().state` | There is nothing to write to |
| `explore` returns the first failing run | it also compares every pair of methods with both serial orders, without a `rule` | That finds the lost update even if the author has no rule in mind |
| `Client` has `create`, `get`, `session`, `destroy` | plus `admin(id)`: `audit`, `stats`, `topology`, `moveLeader`, `reset` | The demo and operators need them. They are kept off the object's own methods |
| `ElasticError.code` has five values | the engine's twelve | They pass through unchanged |

New here: `version` and `renamed` (the sketch left versions to "tagged state"). Field kinds are part of every message and checkpoint. The sketch wanted old nodes to carry fields they do not know. The engine already had another answer, tested under faults: the sender keeps such writes until the receiver is upgraded. That stayed.

One thing the sketch had wrong: `simulate` in ten lines needs somebody to move virtual time. Here time moves while a call is waiting.

## Several quantities per object

Done, and contained. Shares, grants, returns, spent and minted counts are kept per quantity. A copy still has one borrow and one numbered return at a time, and each may carry several quantities, so the rules that make them safe did not change. The limits: a quantity is declared in `state`, not made at run time, and it cannot be renamed.

## Open

- A method that takes in a loop (`while (s.stock.take(1))`) asks for one unit more each time. A copy gives up after three borrows and lets the leader run it. The leader gives up after 50 runs (`overloaded`).
- "None left" can be a few units early, as before: while units are on their way to a copy, or while a merge elsewhere has put some back.
- Sets and the keys of `each` only grow. Logs, deleted rows and slots of finished copies are taken care of since review round 2 (`reviews/round2.md`).
- About 1,000 new keys a second per object, by default. More are refused.
- No refill, no expiry and no timer. `reviews/round2/spend-budget.ts` shows what that costs.
- `explore` runs on two copies and in virtual time. It cannot find a mistake that needs three.
- `reviews/api-sketch/probes.ts`, `reviews/round1/` and `reviews/platform-probes/` were written against v1 and run only at the commits they name.
