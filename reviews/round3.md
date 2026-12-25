# Review round 3 (RR3): the last look

Reviewed 2026-12-24 and 25 at `dd602d3`. All fixes are in the working tree. Everything ran in the simulator, in local workerd or on a local Rivet engine, on one busy laptop. Nothing was deployed.

## Verdict

**The runtime is good enough to publish as a research prototype. It is not something to keep real data in yet.**

What can be claimed today:

- **In simulation, with the final code, the safety promises held.** 250 random runs (1,250 object lives, 271,000 acknowledged calls) mixed crashes, lost, late and repeated messages, leader moves, a rolling deploy, compaction, a full key table and `destroy` with nodes down. No unit was in two places, no acknowledged call was lost, no keyed call ran twice, and there was never more than one live leader per life of an object.
- **The same core sells correctly on two local hosts.** On workerd and on a Rivet engine: 0 oversold, 0 duplicates, also after killed processes.
- **The API works as its README says**, from a clean install.

What cannot be claimed:

- **That it is free of bugs.** This round found one more way to get wrong data, and a copy that could lose contact for ever. Both were in the simulator's reach all along. Each round has found fewer and rarer defects, but none has found nothing.
- **Anything about deployed Durable Objects**: latency, cost, eviction, limits. All of that is simulated or local.
- **Availability.** There is no failover. One copy that is down can block "sold out", exact methods and retries with a key.

## 1. Findings

Tests are in `runtime/test/round5.sim.test.ts` unless another file is named. Each failed before its fix.

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High** | **A late report was counted twice after a compaction.** An exact method asks a copy for its writes. If the copy finished and was compacted before the answer arrived, the leader joined that answer again: a counter showed 10 instead of 5, and records dropped with `dropWhile` came back | Fixed: "a report that arrives after its copy has finished ..." |
| 2 | Medium | **A copy could stay out of contact for ever.** A copy that missed many leader moves sent each message through every former leader. If that took longer than 3 s, no answer ever arrived: a listed copy got no news, and a retired one kept running its timer. Stress seeds 71 and 119, with 14 moves in the direct test. The writes did arrive | Fixed: sealed leaders learn a shorter way. "a copy that missed many moves ..." |
| 3 | Medium | **`destroy` left copies running if the leader was down**, and `silent` named only the leader. So copies that nobody named went on acknowledging writes, against the contract | Fixed: the directory stops the published copies itself. "stops the copies even if the leader is down ..." |
| 4 | Medium | A leader without room for keys said `ran: "no"` for an exclusive call that a copy on older code may have run as a merge. A caller who trusts that may do the work again under a new key | Fixed: `unknown`. "a full leader does not say ..." |
| 5 | Low | Units of a removed quantity went back into the pool if an old copy had put them, or never received its grant. A later field of that name could sell them, unless the leader had restarted or moved in between | Fixed: written off. "units put by an old copy ..." |
| 6 | Low | The README's setup for your own project does not type-check: the two type packages it asks for collide | Fixed: `skipLibCheck` is now in the README |
| 7 | Low | Six sentences of the contract were wrong or incomplete (section 4) | Fixed |

No fix changed a message or the journal format.

## 2. Round 2's new mechanisms

| Question | Answer |
|---|---|
| Compaction and a lagging or restarted copy | Safe. The log starts anew, so the copy gets the whole state, which replaces its own |
| Compaction and a leader move | Safe. Both run under one lock |
| Compaction and a late message from a finished copy | Safe for gossip, **not for a report** (finding 1) |
| A keyed retry whose answer named dropped records | Safe. The stored answer is a copy |
| `dropWhile` with another predicate in each version | Safe. What travels is a count per writer, and the harness does this |
| Can a full key table say anything but `ran: "no"`? | Yes: `unknown`, for a merge without `first: true`. That is right, because nobody has asked the copies. It wrongly said "no" in one case (finding 4) |
| Can a full key table block the object? | No. Calls without a key, known keys, `audit`, leader moves and `destroy` go on, and new keys work again after 20 s |
| `destroy` under message loss | Finding 3. A silent copy that returns gives nothing back, which is right: its object is gone |
| Removed fields coming back | From a delta or an old journal: no. Units: finding 5 |

## 3. The 11 probes that still fail

I ran them again on the final code: 27 pass and the same 11 fail. I agree with all eleven verdicts, with reservations on three.

| Probe | My verdict |
|---|---|
| K1, one key for two different calls | Caller's mistake. The contract states the condition |
| K8, P2, a small or short-lived key table | The old defect is gone. The probes expect the old behaviour |
| K11, a repeat delivered after 2.5 deadlines | Acceptable limit. By default a key lives 10 minutes, and at least 20 s under pressure |
| **Q1, "none left" up to 100 ms after stock was added** | **Acceptable, but it is a false answer and not only a slow one.** It hits the shop that restocks and buys at once. The contract said so; the comment on `take` still promised "the whole object's answer", and is corrected. `exhaustedBackoffMs: 0` turns it off, and an exclusive method never has it |
| **Q2, units beyond 2^53 are dropped** | Acceptable, because no real object gets there. But the call is acknowledged and `audit()` still says `consistent: true` |
| V2, a removed quantity comes back | Fixed for the leader in round 2. The same hole was open for copies (finding 5) |
| **D1, a slow `destroy` removes a later object** | The behaviour is right: that `destroy` had not looked up its target yet. The wording was wrong: contract and code comment said that an object made later is safe. Both corrected |
| F1, an exact method sees a concurrent write | Right as documented |
| T1, returning what `take` gave | Right: refused by the types and at run time |
| L4, two values with one revision | Cannot occur: one leader gives out revisions |

**Writes that unreachable nodes accept during `destroy`** are also an acceptable limit, but only as long as `silent` is complete. Until this round it was not.

## 4. The contract, sentence by sentence

**Corrected:**

- A merge does not always run nearby: not with a key and without `first: true`, not on a copy that has just restarted, and not on one with older code.
- What a full key table answers, and that nothing else is refused.
- With `leaseMs`, units of a lost copy *are* issued again if it returns.
- Which object a late `destroy` can hit.
- What `silent` means if the leader is silent.
- What a call to a new method gets from older code.

**New tests** for `first: true`, the full key table, new methods, and `destroy` without a leader. "All copies reach the same state" now points at a test that compares states; it pointed at one that checks only the join.

**Still without a test that shows them:**

| Sentence | Why |
|---|---|
| Null can be early because units are on their way to a copy | The test it names would tolerate it, but does not show it |
| `retryable` is true only if repeating cannot do harm | Single cases are tested, not "only" |
| Calls with different `key` arguments of an `exclusive` have no promised order | The runtime orders them all, so nothing can show it |
| A merge on a copy that has just restarted is forwarded | Tested for the counters it protects, not for the route |
| If the leader is silent, a copy it had just started may be missing from `silent` | Reasoned from the code |
| Everything under "Not promised" | By nature |

## 5. The stress harness

`runtime/test/stress.sim.test.ts` now also covers compaction at random moments, `dropWhile` with a predicate per version, a removed counter and a removed quantity, a second quantity in every order, a table of 60 keys on two seeds in five, slow answers, exact methods, and `destroy` with nodes down.

New checks:

- Records kept plus records dropped equal the runs, also in what an exact method sees.
- An exact method sees every call acknowledged before it.
- Nobody outside `silent` answers after `destroy`, also through a router that keeps its old route.
- An idle object runs no timer and writes nothing.

| Run | Seeds | Result |
|---|---|---|
| With the fixes of findings 1, 3, 4 and 5 | 1 to 260 | Two counterexamples: seeds 71 and 119 (finding 2) |
| Final code and final harness | 1 to 250 | None. The key table refused 24,100 calls, 282 `destroy` calls had silent nodes, and 361 idle periods were clean |

I changed the harness between the two runs, so those seeds no longer give the same run. The direct tests are what reproduces the findings.

**What it cannot find.** I broke six mechanisms, with 24 to 60 seeds each. The harness caught two: joining late gossip from a finished copy, and round 2's `destroy` (finding 3; at first my check for it was itself broken). It missed the other four:

- the late report of finding 1;
- the units of finding 5;
- compaction without a new log;
- early eviction of keys.

Each of these has a test of its own. So 250 clean seeds are good evidence, not proof.

## 6. The whole stack

| Suite | Result |
|---|---|
| Runtime typecheck; there is no build step | Pass |
| Simulator tests at `SEEDS=150`, without the stress harness | 179 of 179 |
| Workerd tests | 10 of 10 |
| Examples: typecheck, tests at `SEEDS=40`, `classify`, `swarm -- --agents 50` | Pass, 9 of 9; no counterexample; 0 double claims, 0 overspend |
| `experiments/limits`: `npm test`, `npm run bugs`, typecheck | 6 of 6, 13 of 13, pass |
| `demo/worker`: typecheck, and a sale of 60 tickets at 150 requests/s for 10 s on local workerd | Pass; 60 sold, 0 oversold, 0 duplicates, 0% errors, 5 copies |
| Rivet adapter on a local engine, with the log cap from its README | 6 of 6 |
| Quick start from a clean copy with `npm ci`, and in a new project | Test passes, the worker answers, a repeated key gives the same ticket. Finding 6 |
| Objects of round 2 (`reviews/round2/`) | 3 of 3 |

Not run: the dashboard and site builds, the Rust prototype and the browser showcase, because nothing in them changed.

## 7. Known limits, for the README

1. **Never deployed.** Every number is simulated or local.
2. **No failover.** While a leader is down, exclusive calls fail. A copy that is down keeps its units, and blocks "sold out" (unless `escrow.leaseMs` is set), exact methods, and retries of merges.
3. **"None left" can be early**: by units on their way, and for up to 100 ms after stock was added.
4. **No timers.** Budgets do not refill and reservations do not expire by themselves.
5. **Keys are kept for a limited time**: 10 minutes, or as little as 20 s above 33 keyed calls a second. About 1,000 new keys a second per object; more are refused.
6. **`destroy` cannot stop a node it cannot reach.** It lists the node, and what that node accepts is lost. `reset` does not wait for old copies at all.
7. **Sets and keys of `each` only grow**, and compaction, checkpoints and moves handle the state in one piece.
8. **A merge can decide from old data.** The types do not stop it; `explore` finds many cases, not all.
9. **`audit()` does not compare the state with the books.** It checks where units are, not that a `quantity` in the state shows the same number.
10. **Stored data has no upgrade promise yet**, and the package is not on npm.

## 8. What I would do next

1. Run the ticket sale on deployed Durable Objects, with crashes, for a day.
2. Let `audit()` compare each quantity in the state with the books. That would have caught this kind of double count in production.
3. Give a serving copy a lease, so that `destroy` and failover have an upper time limit.
