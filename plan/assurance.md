# Assurance: do the project's own tests find its defects?

Work of 2026-12-25 on top of `322d6dd`. Everything ran in the simulator or in local workerd, on one busy laptop. Nothing was deployed.

## Answer

**Mostly, now. They did not before.**

- I wrote 146 mutants: edits that each break one mechanism, among them every past finding that can still be expressed as one edit. The old stress harness, by itself, noticed **63 of 146** (43%) in 12 seeds, and 73 (50%) in 45 seeds. The new one notices **136 of the same 146** (93%) in 200 seeds, which take about as much CPU as 45 old ones.
- I added 12 mutants for what this round found and fixed. Over all 158 the harness alone kills **144 (91%)**. Six of the survivors are real gaps, and each has a direct test. The others are second lines of defence.
- **Nine defects in the runtime** came out that three review rounds had missed. The harness found eight by itself. The worst, a keyed call that could run twice, was reported by the failover work, and the harness finds it too since it repeats calls. All are fixed, each with a test that failed before.
- **It is still not proof.** The mutants are my own, and I improved the harness until it killed them. So the kill rate says less about defects of a kind that I did not think of. The generated mutants (section 2) are a small check on that.

The next review round should be duller. I would still not guard money with this before the outside checks in section 6.

## 1. What changed in the harness

`runtime/test/stress/`: the object (`object.ts`), a sequential reference model (`model.ts`), and the run (`harness.ts`).

| Before | Now |
|---|---|
| Every seed did everything at once, 2.5 s of CPU | Each seed draws its own mix: which faults, how often, how large the internal tables are. About 0.5 s of CPU |
| "Nothing acknowledged is missing, nothing ran twice" | The state names every call that ran, and for exclusive ones the order. **A plain sequential object replays them, and every field must agree** |
| Checked at the end of a life | The same model checks what any read or exact method sees at any moment, because a node must always know a consistent cut |
| `stalenessMs` not checked | A read may not miss a write that was acknowledged longer ago than the read says |
| Exclusive results unique | One order without gaps, which respects real time, with the results that the model gives |
| `audit()` when calm | Also under load, and it compares the state with the books |
| No check of "none left" | A single careful buyer: while units exist, "none left" is wrong, also if holders crash and gossip is lost. Then new stock must be on sale everywhere |
| Keys checked through retries | Also: every young key is known to somebody, and a `ran: "no"` is wrong if the call had run |
| Nothing after `destroy` but five calls | Old routes are used for seconds afterwards. `silent` must be complete, and must not name nodes that were there |

New faults: every kind of message can arrive twice (except a write without a key, and `reset`), nodes that are cut off from each other but not from their users, crashes at the moment of a chosen message, failed disk reads and writes, copies that come and go for no reason, new nodes on the old version during a deploy, and logs, journals and key tables small enough to overflow.

**Compaction hardly ever ran in the old harness.** The rule "only if a tenth of the state goes" stopped it. That is why the compaction mutants survived in round 3.

The simulator itself now runs two to three times faster in Node, with identical runs per seed.

## 2. Kill matrix

"Harness": the stress harness alone. "Tests": every other simulator test. Numbers are mutants killed.

| Invariant (AGENTS.md) | Old set | Old harness, 12 seeds | Old harness, 45 seeds | Old tests | Now | New harness, 200 seeds | New tests |
|---|---|---|---|---|---|---|---|
| 1. A token is in one place | 26 | 20 | 20 | 22 | 27 | 25 | 23 |
| 2. One live leader | 22 | 10 | 13 | 18 | 22 | 20 | 18 |
| 3. Joins | 10 | 4 | 4 | 10 | 10 | 10 | 10 |
| 4. Totals, not increments | 3 | 2 | 2 | 3 | 3 | 3 | 3 |
| 5. Repeats after a failure | 13 | 8 | 8 | 10 | 15 | 14 | 13 |
| 6. A run leaves only its delta | 2 | 0 | 0 | 2 | 2 | 2 | 2 |
| 7. Recovery | 15 | 6 | 9 | 13 | 15 | 14 | 13 |
| 8. Versions | 12 | 6 | 6 | 9 | 13 | 12 | 12 |
| 9. `ran: "no"` is a promise | 6 | 1 | 3 | 4 | 8 | 8 | 6 |
| 10. Keys outlive repeats | 6 | 2 | 2 | 4 | 7 | 4 | 5 |
| 11. Compaction replaces | 8 | 0 | 1 | 5 | 8 | 7 | 5 |
| 12. Determinism | 2 | 0 | 1 | 0 | 2 | 2 | 0 |
| The rest of the contract | 21 | 4 | 4 | 18 | 26 | 23 | 24 |
| **All** | **146** | **63** | **73** | **118** | **158** | **144** | **134** |

Harness and tests together: 126 of 146 before, **152 of 158** now. The 6 that nothing kills are all second lines.

"Old set": the 146 mutants of the unchanged code. "Now": with the 12 for this round's fixes. The tests ran at their default seeds. One mutant got at most 150 to 300 s of CPU. 45 old seeds and 200 new ones both take about 100 s of CPU.

**Survivors of the harness**

| Mutant | Verdict |
|---|---|
| `old-grant-repeated`, `handoff-ignores-reset`, `successor-not-retired`, `leader-key-ignored-after-gather`, `nothing-held-back`, `reused-key-dropped-first`, `second-answer-wins`, `compact-own-slots` | Second line: another check holds the promise, as far as I can see from the code. `known.mjs` says which one |
| `held-lost`, `merge-after-final`, `lost-grant-waits`, `outdated-read`, `late-repeat`, `init-answer-needed` | **Real gaps.** Each needs two or three rare events within milliseconds. A stress harness has caught every one of them at some time: four as a defect of the runtime, one in an earlier campaign, and `held-lost` only the old harness. That is luck. Each has a direct test in `round6.sim.test.ts` |

Which rare mutants die depends on the seeds: campaigns at 100 to 200 seeds, while I still changed the harness, gave 87% to 92%. Take 91% as "about nine in ten".

**Generated mutants.** I also took a fixed sample of 80 small changes that a program made (`<` to `<=`, a statement left out, and so on) in the eight hot files. The harness killed 45 in 60 seeds (56%). I looked through the 35 survivors by hand. Most change counters, event texts, waiting times, argument checks or tidying up, or remove a second check. Two showed real holes in the harness (a read that does not say how old it is; one key for two different methods), which are now closed. I did not analyse each survivor to the end.

## 3. Defects found in the runtime

"Seed" is the seed at the time. The harness has changed since, so the test is what reproduces a finding. Tests are in `runtime/test/round6.sim.test.ts`.

| # | Severity | Defect | Found by |
|---|---|---|---|
| 1 | Medium | **Half a write became visible.** An older copy with a newer leader kept back the fields that the new version renames or removes, and sent the rest. Others saw a sale in the counter and not in the list, and the copy could not retire until it was upgraded | Seed 38 |
| 2 | Medium | **A read could be older than it said.** "10 ms old", and it missed a write acknowledged 300 ms before. The read was waiting when its copy learned that its leader runs a newer version | Seed 106 |
| 3 | **High** | **A keyed call could run twice** if the network delivers one message with `first: true` twice. Two ways: the copy had forwarded the first one because it had just restarted, or it was retiring when the second one came | The failover work (`plan/failover.md`), then seed 216 once the harness repeated calls too |
| 4 | Medium | **`ran: "no"` from somebody who cannot know.** A repeated call with a key was told "did not run" by a leader that was moving, a node that could not recover, or because the directory did not answer. An earlier call may have run. This is round 3's finding 4 in three more places | Seeds 3 and 4 |
| 5 | Low | The router's last repeat could leave after `opTimeoutMs`, and reach a leader that had forgotten the key | Seed 6 |
| 6 | Low | `create` failed for ever, although the object served, if the answer to the first `init` was lost and the leader kept moving | Seeds 284, 428 |
| 7 | Low | `destroy` with the leader down did not know copies that had been unlisted a moment before. They went on, and `silent` did not name them | Seed 590 |
| 8 | Low | `audit()` overtaken by `destroy` reported lost units. A false alarm, but one that an operator would act on | Seed 30 |
| 9 | Low | Units granted to a copy that never got the answer stayed "on their way" until somebody bought there or the copy retired. In a region that only reads, others could be told "none left" for as long | Seed 875 |

**About finding 3.** Confirmed on the current code before the fix. A copy now writes down that it will never run a call which it forwards, and answers a call that it has run itself. I do not know whether Cloudflare can deliver one RPC twice.

**What callers may notice.** A call with a key and without `first: true` can now end as `unknown` where it said `no`, while the leader or the directory is out of reach. `reset` takes as long as `destroy` and returns `{ silent }`. The wire format has one new optional field, `sure`; nodes of both kinds can work together.

## 4. Contract coverage

New tests for the sentences that round 3 listed as untested, all in `contract.sim.test.ts`:

- "none left" can be early while units are on their way;
- `retryable` is true only if a repeat does no harm, for every message that can be lost;
- a copy that has just restarted forwards merges;
- with the leader silent, a copy that it had just started may be missing from `silent`;
- exclusive calls with one key are ordered.

New sentences, each with a test: `reset`, a message that arrives twice, and who may say "did not run" about a repeat.

`audit()` now compares each quantity in the state with the books. `reset` waits for the old nodes and names those that are silent. I kept it, because the demo and the experiments use it.

Still without a test: that calls with *different* keys have no promised order (the runtime orders them all, so nothing can show it), and the list under "Not promised".

## 5. What the tests still cannot see

1. **Anything about real Durable Objects.** The simulator assumes that storage is atomic and ordered, and that a dead instance never runs on. Workerd has its own rules for input gates, alarms and two instances that overlap.
2. **A disk that lies**: a write that was confirmed and is gone, or a row that comes back damaged.
3. **Clocks that drift.** Clocks are wrong by a constant here, never fast or slow. `escrow.leaseMs` allows for 10% and nothing tests it.
4. **Messages that are stuck for longer than a key lives.** Keys are kept for twice `opTimeoutMs`. A call can wait at a leader that is moving, be forwarded, and wait again. With the defaults (10 s and 3 s) there is room; with a small `opTimeoutMs` there is not. A deadline inside each message would close this.
5. **A refusal under repeated delivery.** If the network repeats a message whose first copy was refused with `ran: "no"`, the second may run. Without a key nothing can stop it.
6. **`reset` delivered twice** erases twice. `destroy` names the life it means; `reset` does not.
7. **Slow growth.** Lives are short, so leaks and costs that build up over days do not show.
8. **The typed API's edges** (bad arguments, error texts, types), the policy, and `explore`. They have tests of their own, and no mutants.
9. **What nobody modelled.** The checks and the runtime share one author's idea of what is right.

Most failures on the way were mistakes in the harness, not in the runtime. I traced each to its cause before I called it either.

## 6. What to do next, in this order

1. **Run the ticket sale on deployed Durable Objects with a Jepsen-style checker.** `model.ts` is already the checker: it needs the list of calls and the final state, and does not care where they come from. Kill objects, move leaders, deploy in the middle, for a day. This is the only item that tests the assumptions in 5.1. Days of work, little money.
2. **A small TLA+ or P model of handoff, grants and returns, and keys with compaction.** Findings 3 and 4 are short interleavings that a model checker finds in seconds and random search in hundreds of seeds. Keep it to those three protocols. One to two weeks.
3. **An outside audit, before anybody's money.** With the mutants, the model and the deployment results in hand, so that it starts where we stopped.
4. **Simulated time for real workerd: not now.** It would be the best of both, but I know of no such tool, and item 1 gives most of the value.

Cheap additions along the way: clock drift in the simulator, a deadline in each message, and a mutant for every future fix.

## 7. Making it routine

| When | What | Time here |
|---|---|---|
| Any change to `runtime/src/core` | `SEEDS=100 npm run stress`, `npm run mutants -- --check` | about 1 min |
| A change to the harness | `npm run mutants` (34 mutants, 60 seeds) | a few minutes |
| Before calling a round done | `npm run mutants -- --all`, and `SEEDS=150 npm run test:sim` | about 40 and 10 min |
| Every push that touches `runtime/` or `examples/` | `.github/workflows/runtime.yml`: typecheck, all tests, 100 fresh stress seeds, the quick mutants | not yet run on GitHub |

A mutant that no longer applies stops the script, so mutants cannot rot in silence. A survivor that `mutants/known.mjs` does not explain fails it.

## 8. Final runs

On the final code and the final harness:

| Run | Result |
|---|---|
| Runtime typecheck | pass |
| All simulator tests at `SEEDS=150`, stress harness included | 205 of 205 |
| Stress harness, 400 seeds that I had not used before (5000 to 5399): 612 lives, 73,598 acknowledged calls | no failure |
| Workerd tests | 10 of 10 |
| `npm run mutants` (34 mutants) | all killed |
| Examples: typecheck, tests at `SEEDS=40`, `classify` | pass, 9 of 9, no counterexample |
| `experiments/limits`: tests, `npm run bugs`, typecheck | 6 of 6, 13 of 13, pass |
| `demo/worker`, `adapters/rivet`, `deploy/worker`: typecheck | pass |

Not run: the Rivet suite, the site build, and the workflow on GitHub.
