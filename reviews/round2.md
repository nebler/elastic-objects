# Review round 2 (RR2): the typed API as a user meets it

Reviewed 2026-12-24 at `b364c79`. All fixes are in the working tree. Everything ran in the simulator or in local workerd on one laptop. Nothing was deployed.

## Verdict

**I would publish this API as a research preview now, after the fixes in this round. I would not yet ask anyone to depend on it.**

The design is right. Two new objects written from the README alone type-checked and passed their tests with no change to the runtime. The mistakes that v1 allowed are now compile errors, and what slips through fails loudly. v1 is gone from the public surface.

`b364c79` itself was not ready:

- **Five ways to run a write twice.** The worst needed only a leader restart (probe K7).
- **Silent loss of a renamed field** if a deploy skips a version (V1).
- **A quick start that did not run as written.**

These are fixed. The distance to "yes, depend on it":

1. **Run it on deployed Durable Objects.** Every latency, cost and platform claim is simulated or local.
2. **Budgets that refill and holds that expire.** They can be written, but cost about 25 lines, a cron trigger and a round trip to the farthest copy. This is the first thing a backend developer will try.
3. **Packaging.** It is not on npm, and it ships TypeScript source, so every user needs the runtime's own type packages.
4. **A promise about stored data.** Journals of 0.1 and 0.2 are refused. From the first real user on, format changes need a migration.

## 1. Cold use

Both objects are in `reviews/round2/`, with `cold.test.ts` (`npm i && npm test`).

- **`spend-budget.ts`**: a spend budget per customer, with a refill per window, holds and expiry.
- **`trip-doc.ts`**: a shared trip page with seven fields of six kinds: title, to-dos, comments, votes, presence and a lock.

| # | Stumble | Status |
|---|---|---|
| 1 | Quick start step 2 does not run: `TicketSale`, `test` and `expect` are not imported | Fixed. The README now shows real files, and a test compares them |
| 2 | Step 3 does not compile in strict mode (`env`, `req` untyped), and never creates the object, so the first request answers `not_found` | Fixed, and run on workerd |
| 3 | Nothing says how to install the package, or that its source needs `@cloudflare/workers-types` and `@types/node`. Without them: 20 type errors inside the runtime | Documented. The cause (it ships source) is open |
| 4 | **No refill and no expiry.** See below | Recipe added, open |
| 5 | A log could never be shortened, so holds grew for ever | Fixed: `dropWhile` |
| 6 | `sleep`, `settle` and `regions` of the test kit were not documented. I guessed `sleep` | Fixed |
| 7 | Virtual time starts near 0, so "has a new window begun?" says no in a test | Documented |
| 8 | `create` gets no `ctx`, so an object cannot store when it was made | Open, low |
| 9 | Forgetting the type of the arguments gives `any` in the method and at the caller, without an error | Documented; TypeScript offers no good way to refuse it |
| 10 | Whether `value()` exists on a `quantity` in an exclusive method was unclear | Documented (only with `sees`) |
| 11 | Error texts still gave v1 advice ("Return a delta instead") | Fixed |
| 12 | A wrong binding name gave "Cannot read properties of undefined", reported as `ran: "unknown"` | Fixed: it names the binding |

**How badly does the missing refill hurt?** The object works and never overspends, but:

- **Somebody must call `refill` and `sweep`.** An object has no timer. A customer who is refused at the start of a new window stays refused until that call.
- **Both need `sees: "acknowledged"`**, because holds are made on copies. So they cost a round trip to the farthest copy, and fail while any copy is unreachable.
- **Settling a hold is exclusive too.** The spend is local; giving back the unused part is not.

A `quantity({ refill: { amount, everyMs } })` would remove most of this. The leader is the only one that issues serials and already has a tick, so it could mint lazily when a borrow or an exclusive call arrives. Holds that expire are harder: the copy that issued the hold must decide between "settled" and "expired". I did not start either.

## 2. Against the design

Findings of `reviews/api-and-primitive.md`:

| Finding | State |
|---|---|
| 1. Unvalidated quantities | Done |
| 2. A failed handler is not rolled back | Done |
| 3. Writing state in place loses data | Done at run time. **Now also a compile error** for rows, registers and records |
| 4. Inherited names as keys | Done |
| 5. State cannot change shape | Done. It lost renamed fields if a version was skipped, and units of a removed quantity could come back. **Both fixed** |
| 6. One object per definition | Done |
| 7. Retries run twice | Done with keys. **Six holes fixed** in this round |
| 8. Untyped call site | Done |
| 9. Wrong merges pass their tests | Done as far as types can; `explore` covers `peek()` |
| 10. Errors do not say whether the op ran | Done |
| Gaps "now": refunds, several pools, large takes, order per key | Done. The order per key is only a promise |
| Gaps "soon": sessions, freeze | Not built, and documented as such |
| Reservations that expire | Not built. See section 1 |
| Causal consistency per copy: "test it, then promise it" | Not tested, not promised |

The five changes:

| Change | State |
|---|---|
| 1. Validate, and make handlers atomic | Done |
| 2. Typed fields | Done |
| 3. `get(id)` with typed stubs | Done |
| 4. Keys and `ran` | Done |
| 5. The contract with its tests, `simulate`, `explore` | Done. The test only checks that the named tests exist; I found six sentences that were wrong or incomplete, and corrected them |

**The deviations in `V2-NOTES.md` are justified.** I looked hardest at two:

- **`first` instead of `retry`** is better than the sketch, because forgetting it costs time and not correctness.
- **A key only if the caller passes one** is right for cost. It also means that the shortest call, `sale.buy({ userId })`, cannot be retried safely. The quick start therefore shows a key.

**Is v1 gone?** Yes, from exports, types, README, `llms.txt` and `AGENTS.md`. `defineCore`, `lattice` and `sequence` are not reachable through the package. `SHOWCASE.md` still taught four kinds of method; fixed.

**Do the type tests fail for the right reason?** Yes. I removed each `@ts-expect-error` and read the error. One line had asserted that a bug was correct: returning what `take` gave back compiled, and could never work.

**Mistakes of my own:** about 25, of which 19 are now type tests.

| Mistake | At `b364c79` | Now |
|---|---|---|
| Return `s.n.peek`, a handle, an iterator, or `take(1)` | Compiles, fails at the call | Compile error |
| `row.done = true`, `order.value().push(x)`, changing a record | Compiles, fails at the call | Compile error |
| `async create` | Compiles, fails at `create` | Fails when defined |
| A function in `register()` | Compiles, fails at the first read | Fails when defined |
| A removed field that nobody mentions | Dropped silently | Refused with `version` |
| Unchecked null, `counter` without `()`, misspelled option, plain function as method, number as `key`, `key` with `sees`, `delete` in a merge, text as amount, no region, misspelled call option, no creation parameters | Compile error | The same |
| Unknown region, empty id, `take(1.5)`, a class instance in state | Fails loudly | The same |
| `first: true` without a key | Ignored; harmless | The same |
| Untyped arguments | `any`, silently | Documented |

## 3. Call sites

| Call site | Judgment |
|---|---|
| `runtime/examples/ticket-sale.ts` | Good. `defineTicketSale(remaining)` exists only for the Blood demo, so the README now shows a plain version |
| `examples/agent-swarm/swarm-board.ts` | Good, and the best example of the API. Nothing is ported mechanically |
| `examples/agent-swarm/agents.ts` | Good: typed stubs, and a key per logical call |
| `demo/worker` | Good. It sends no keys, so a lost answer shows as an error. That fits a demo that counts requests |
| `adapters/rivet` | Good. `any` only where RivetKit gives no types |
| `examples/agent-swarm/worker/index.ts` | Calls methods by a string from HTTP. Acceptable for a load generator, not an example to copy |
| `examples/` as a whole | Imports `../../runtime/src/...` instead of the package. Open, low |

**`experiments/limits` and the engine tests on the internal form are not a problem.** They need objects that the typed API refuses, such as wrong joins. The risk is that only hand-written joins get the hard tests; half of the stress seeds, the compaction harness and `v2.sim.test.ts` run typed objects.

## 4. The author's open items

| Item | Result |
|---|---|
| A key can expire inside the retry window | **Fixed.** A key is kept for at least twice `opTimeoutMs`, and the router repeats a call for at most `opTimeoutMs`. A node without room refuses new keyed calls as `overloaded`. The limit is about 1,000 new keys a second per object by default (computed: 20,000 keys / 20 s) |
| State only grows | **Mostly fixed.** See below |
| Calls answered after `destroy` | **Fixed.** The directory hides the object, the leader and every copy stop, and then `destroy` returns. Nodes that could not be reached are listed in `silent`; for those the window stays open, and only a lease on serving would close it |
| 0.2 journals are refused | **Acceptable today**, because nothing was ever deployed. It was only in the changelog. It is now in the README, and the error says what to do |

### Compaction

**What grows, and what now happens to it:**

| State | Now |
|---|---|
| Records of a `log` | `dropWhile(test)` forgets the oldest ones. It is part of the join: a cut per writer that only rises, so late deltas cannot bring a record back |
| Slots of finished copies in `counter` and `quantity`; markers of deleted `table` rows | The leader merges or drops them by itself: every 2,000 changes, if at least 64 entries and a tenth of the state go |
| Members of a `set`, keys of `each` | Still only grow |

**Why the leader may compact.** A compacted state must replace the old one and never be joined with it. That holds because:

1. Copies hear only from the leader. Its log starts anew, so each copy gets a whole snapshot next, and that path already replaces.
2. A copy counts as finished only after its final message. It runs nothing after that, and the leader ignores what arrives from it later.
3. A handoff and a compaction share one lock, and the journal starts again with a checkpoint.

**Test:** random compactions under 3% loss, repeated gossip up to 4 s late, crashes, leader moves, and copies that come and go. When I let the leader join late gossip from finished copies, or skipped the snapshot, it failed within five seeds.

**Next step for `set` and `each`:** a `remove` in exclusive methods needs a tombstone that the same compaction can drop. The hard part is a copy that adds the key again at the same moment; "the add survives" is probably the right rule.

## 5. Findings

Tests are in `runtime/test/round4.sim.test.ts` unless another file is named. Letters in brackets are inherited probes (section 6).

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** | After a restart, a key that was forgotten and used again could be dropped first, and a retry ran twice [K7] | Fixed |
| 2 | **High** | A router on older code that takes a write for a read repeated it [K3, K9] | Fixed |
| 3 | **High** | A deploy that skips a version silently dropped a renamed field [V1] | Fixed: `removed`, and several old names |
| 4 | **High** | Keys dropped within the router's own retry window [K8, P2] | Fixed |
| 5 | Medium | A keyed merge ran again after its method became exclusive [K10] | Fixed |
| 6 | Medium | One keyed call could run in two lives of an object [K6] | Fixed |
| 7 | Medium | Calls acknowledged after `destroy`, and lost | Fixed (`contract.sim.test.ts`) |
| 8 | Medium | A method that changes its arguments changed them for its next run, and for its key [A2, A3] | Fixed |
| 9 | Medium | Units of a removed quantity came back with a later field of that name [V2] | Fixed |
| 10 | Medium | An idle heartbeat from an older leader made an upgraded copy forward every call [V3] | Fixed |
| 11 | Medium | `stalenessMs` ignored writes that a copy keeps back for a newer leader [F2] | Fixed |
| 12 | Medium | "None left" to somebody who had just put units back on that copy [Q3] | Fixed: `ran: "no"` instead |
| 13 | Medium | The deadline did not cover the first directory lookup [K5] | Fixed |
| 14 | Medium | `destroy` left parts of large log rows on disk [D2] | Fixed |
| 15 | Medium | The quick start did not run | Fixed (`readme.sim.test.ts`) |
| 16 | Low | `sees: "acknowledged"` showed units that it could not take [Q5] | Fixed |
| 17 | Low | An object and an array of pairs had the same key fingerprint [K2] | Fixed |
| 18 | Low | A callback on a stored `Uint8Array` could write to it, even in a read [A1] | Fixed |
| 19 | Low | `explore` failed on `bigint` records [L3]; `-0` and `0` differed in a `max` [L1]; ranges near 2^53 were miscounted [Q6] | Fixed |
| 20 | Low | The contract was wrong or incomplete in six places (key reuse, early null, concurrent merges, key retention, removed fields, `destroy`) | Fixed |

One hole was in my own first fix: a leader with a full key table said `ran: "no"` for a call that a copy may have run. Probe K12 caught it.

## 6. Probes inherited from the second reviewer

The second reviewer was cut off before writing a report. Its folder `reviews/round2-astra/` holds 38 probes. I ran all of them on the current tree with `WORKTREE=1 bash run.sh`: **27 pass and 11 fail.** Each failure is explained below. In its earlier log against `b364c79`, 20 of the 23 probes that existed then failed.

| Probe | Verdict | Status |
|---|---|---|
| A1, A2, A3 | Real | Fixed |
| K1 a merge and an exclusive share a key | Caller's mistake: one key for two calls. The leader cannot know of a merge that no copy has reported. The contract promised a refusal without that condition | Contract corrected. Probe still fails |
| K2, K3, K5, K6, K7, K9, K10 | Real | Fixed |
| K4 an expired key after a leader move | The move made keys look new again | Fixed |
| K8 eviction inside one dispatch | Real | Fixed. The probe still fails, because its second call is now refused as `overloaded` |
| K11 a repeat delivered 2.5 deadlines late | Wrong expectation. No finite retention survives an unlimited network delay | Limit documented. Probe still fails |
| K12 a full table says "did not run" | Real, in this round's own fix | Fixed |
| Q1 "none left" just after stock was added | Intended: a copy repeats the leader's answer for 100 ms, or each refused buyer would cost a round trip at sell-out. The contract did not say so | Documented, with a test for the 100 ms. Probe still fails |
| Q2 units beyond 2^53 are dropped | Real, but needs 9 × 10^15 units | Documented. Probe still fails |
| Q3, Q5, Q6 | Real | Fixed |
| Q4 | Passes | – |
| V1, V3 | Real | Fixed |
| V2 a removed quantity comes back | Real | Fixed. The probe still fails at an earlier step: its version 2 does not list the field in `removed`, so it is refused |
| D1 a slow `destroy` removes a later object | Wrong expectation. That `destroy` had not returned yet, so it may take effect after the `create` | None. Probe still fails |
| D2 | Real | Fixed |
| F1 an exact method sees a concurrent write | Wrong expectation. The contract's wording suggested it | Contract corrected. Probe still fails |
| F2 | Real | Fixed |
| L1, L3 | Real | Fixed |
| L2 order inside a log | Not promised, but cheap: gossip now keeps each writer's order | Passes |
| L4 two values with one revision | Wrong expectation. One leader issues revisions, so this state cannot occur | None. Probe still fails |
| P1, P3, P4, P5 | Pass | – |
| P2 a `ttlMs` shorter than the retry window | Real | Fixed: refused when configured, which is why the probe still fails |
| T1 returning what `take` gave | Real in the types: it compiled | Now a compile error. The probe still fails at run time, as it should |

## 7. Verification

On the final code, on one laptop, one suite at a time:

| Suite | Result |
|---|---|
| Runtime typecheck, with 40 mistakes that must not compile | Pass |
| Runtime simulator tests at `SEEDS=150` | 171 of 171 pass |
| Stress harness, seeds 1 to 60 | Pass |
| Workerd tests | 10 of 10 pass, twice. One earlier start ended after 2 s without a result; I did not find out why |
| Examples: typecheck, tests at `SEEDS=40`, `classify`, `swarm -- --agents 50` | Pass (9 of 9) |
| `experiments/limits`: `npm test`, `npm run bugs`, typecheck | 6 of 6, 13 of 13, pass |
| `demo/worker` typecheck, dashboard build, site build, `cargo check` | Pass |
| Rivet adapter | 6 of 6 pass, with the log cap from its README. Without it the engine refuses to start on this disk |
| Cold-use objects | 3 of 3 pass |
| `bench/sim.ts`, 2 seeds, against `b364c79` | Simulated latencies, rows and messages are the same. CPU is too noisy to compare |

**Can the new tests fail?** I broke six mechanisms. The tests caught three: joining late gossip from a finished copy, compacting without a new snapshot, and `destroy` not waiting for the copies.

- **Compacting without a snapshot** was missed at first, because every copy had retired before the comparison. The test now compares while copies live.
- **Early eviction of keys** was missed by the randomized test, because the refusal alone already prevents it there. It now has a direct test.
- **Not sealing a copy after its final message** is not caught. I found no way for a call to run there; the seal is a precaution.
- **A leader that does not wait inside one round of `destroy`** is harmless, because the directory asks again.

**Not run:** `npm ci` in every package (only `runtime/`, from a clean export), and `cd demo && npm run showcase`, which needs a browser.

## 8. What remains

| Severity | What |
|---|---|
| **High**, for real use | Nothing has run on deployed Durable Objects |
| Medium | No refill, no expiring holds, no timer (section 1) |
| Medium | The package ships TypeScript source and is not on npm |
| Medium | A copy that `destroy` could not reach still accepts calls, and they are lost. `silent` names it |
| Medium | About 1,000 new keys a second per object by default. Keys live inside the replicated state, so raising the limit makes checkpoints and leader moves larger |
| Medium | Keyed exclusive calls ask copies that have not yet shown that they run the leader's version. While such a copy is dead, they answer `unknown`. Only if `version` is above 1 |
| Low | Sets and keys of `each` only grow |
| Low | Compaction scans the whole state in one step. I did not measure it on a large state |
| Low | `create` has no `ctx`; `examples/` does not import the package by name |
| Low | A quantity that was removed must not get its old name back. If a copy sleeps through the whole version without the field, its old units could still return. Nothing detects that |

### Stale in `site/` (not touched)

- **Chapter 3:** escrow as a fourth class; the decision steps; "bounded staleness"; "the runtime cannot check".
- **Chapter 4:** the hand-written `join` of `TicketSale`, with `lattice.maxMap` and `lattice.union`.
- **Chapter 5:** says that a handoff does not survive a crash; describes `client.sequence`.
- **Chapter 6:** escrow as a kind of method. It should be the `quantity` field.
- **Chapter 8:** the annotation list with `escrow`.
- **Chapter 11:** says that crashes are untested and lose data; and that nothing is durable.
- **Chapter 12:** the whole v1 API reference (`join`, `ctx.mint`, `ctx.replica`, `EscrowOp`, `init`).
