# Does the failover code do what its model says? Checked in both directions

Written 2026-12-25. Code, commands and results: [`experiments/trace-check/`](../experiments/trace-check/README.md). Every run is simulated, on the real core with the failover patch. Nothing was deployed.

## Answer

**Checking runs against the model found no new defect.** In 200 random runs with faults, the code left the model in three ways. One is a defect that was already known. The other two are gaps in the model, and harmless.

**Tests made from the model found no new defect either, and reached no new branch.** The two directions together do notice more broken versions of the vault: of 58 generated changes, 8 were caught here and not by the existing random harness on an equal budget. They noticed none of the ten known surviving mutants.

**Worth keeping, in CI, once failover is merged.** The gain is the step-by-step comparison of state, above all of what is on a vault's disk. It is not coverage.

## What I chose, and why

The vault failover: leaders are elected by three vaults, write to a majority and hold read leases. Its Blood model is the largest in the project, it is the riskiest change that waits to be merged, and [`blood-failover.md`](blood-failover.md) says that no recorded run had been replayed against it. The ticket kernel and the unit model are simpler, and random tests already cover them well.

The step-checker is TypeScript, so it is a second copy of the rules. To show that it matches, both explored the same worlds. In all eight worlds that can be searched completely, the numbers of states, edges and each kind of step are equal; the largest has 105,926 states and 539,177 edges. In the ninth, both find the planted defect after 9 steps. This compares counts, not states one by one. The copy covers elections, writes, answers, leases and reads. It leaves out units, the end of a life, and the "call was sent" mark.

Recording needs 43 added lines: one optional function that the core calls. They are in `hooks.patch`. **The patch is against the failover copy, not today's `runtime/`**, which has no vaults yet.

## Direction 1: runs checked against the model

| | Simulator as it is | Callers get the host's error text |
|---|---|---|
| Runs (40 s of virtual time each) | 100 | 100 |
| Events checked | 1,405,209 | 1,361,669 |
| Runs followed to the end | 100 | 100 |
| Reused ballot | 100 runs | 100 runs |
| Told "did not run", but it did | 0 | **30 runs, 47 calls** |
| Late promise of a ballot that lost | 0 | 1 run |

1. **Told "did not run", but it did: the code is wrong.** This is counterexample 1 of `blood-failover.md`. A leader writes a row and is replaced. The new leader has the row. The old one tells its caller `ran: "no"`. The simulator hides it, because it tells callers only "crashed". The shortest path has 7 steps: a call arrives, one vault takes the row, a second leader asks, three vaults promise, it is elected. Every path of six steps or fewer passes. With one word changed (`Superseded` says `"unknown"`), it is gone in 8 runs and 1,800 paths.
2. **Reused ballot: the model is wrong, the code is safe.** The model gives a restarted leader a fresh ballot number. In the code it starts again at 1 and learns from refusals. It takes one crash and restart to see it. I added this to the port and searched two small worlds completely (105,215 and 36,014 states). No rule broke.
3. **Late promise of a ballot that lost: the model is too narrow.** It lets only promises to *elected* leaders arrive late. The vault applies the same rule to both.

**What the model has and no run ever did:**

| Model action | Why it never appeared |
|---|---|
| A second row sent before the first is confirmed | The journal sends one commit at a time. The model searches behaviour that the code cannot have |
| A late promise to a leader that was elected | Possible, but not seen |
| New rows under an old ballot (`StaleSync`) | Possible by reading `quorum.ts`; not seen |
| All 13 actions of `destroy` and `reset` | The failover stress never ends a life. The patch's weakest part is not tested under takeover |
| The 7 actions of the "sent" mark | No such code |
| 4 actions that only planted defects take | As expected |

The unit and copy actions do happen in the runs. The checker does not follow them, so they are unchecked, not unseen.

Rare is almost as bad as never. A vault crashed with unsaved changes only 5 times in 200 runs.

## Direction 2: tests made from the model

One test is one path to a state plus one step from it, including refused and repeated messages. Every message between a leader and a vault waits until the path delivers it. After each step, the vault's state is compared with the model's. The model was limited to one row in flight, as the code is.

I ran 1,000 paths from each of six worlds, chosen by seed, and all 2,420 paths of the smallest world. Of the 6,000, 4,977 behaved as the model says, 936 showed the known defect, and 87 could not be played, because the code does not send that message. Nothing else differed.

**Branches reached (measured, V8).** Model tests: 600 paths. Existing: the 15 failover tests with 6 seeds.

| File | Branches | Model tests | Existing tests | Together |
|---|---|---|---|---|
| `quorum.ts` | 154 | 124 | 143 | 143 |
| `vault.ts` | 152 | 117 | 140 | 140 |
| `leader.ts` | 664 | 111 | 454 | 454 |
| `journal.ts` | 114 | 70 | 77 | 77 |

**Broken versions noticed (simulated).** The sample was fixed before any run. The harness and the checker used the same three runs of 20 s.

| Sample | Model tests | Harness | Checker on its runs | Anyone |
|---|---|---|---|---|
| Generated changes in `quorum.ts` and `vault.ts`, 58 | 28 | 23 | 17 | 31 |
| Known survivors that apply to this copy, 10 of 15 | 0 | 0 | 0 | 0 |
| Other hand-written mutants, 20 | 0 | 2 | 0 | 2 |

**The 8 that only the model catches** are mostly about the vault's disk: a promise that is not saved, or an answer that does not wait for the write under way. The harness misses them because it rarely crashes a vault at that moment. I then gave the harness alone six runs of 40 s, four times as much. It found 2 of the 8. Six stayed unseen. So part of the gain is speed, and part is a check that the harness lacks. One of the 8 is weak: `auto-quorum-325-179` only ran into the CPU limit in the model tests, and showed the known defect in the checker.

The harness alone noticed two that the model tests missed. One removes the time from a vault's lease; the other only ran into the CPU limit. The 20 hand-written ones and the known survivors are about units, keys, compaction and handoff, which this model does not describe. 27 generated changes survive everything. I did not sort them into harmless and missed.

## Verdict

**Cheap enough for CI? Yes.** 600 paths took about 5 s of CPU and three checked runs about 4 s, a rough figure from a busy laptop. Pass the host's error text to callers there. Until `Superseded` is fixed, that one difference must be on an allow list.

**What must the next model look like, so that both directions come for free?**

1. **One step function for explorer and checker**: "may this step happen here, and what comes out?" Compile it from Blood to wasm, as the ticket kernel is. Then there is no second copy to compare.
2. **Steps with the names and contents of the code's messages.** Most of my work, and all my own mistakes, were in guessing which step an event was.
3. **Nothing that the code never does, and everything that it does.** One commit in flight; a restart that forgets its number; the trial round; the row that a successor writes first.
4. **No sizes in the rules.** Limits belong to the search, because real runs are longer.
5. **Answers that say `no` or `unknown`.** That is where the only defect was.

**What did neither direction see?**

- Units, copies, idempotency keys with an age, compaction, `destroy` and `reset`.
- Whether the object comes back soon enough. One existing test fails at seed 6 ("exclusive calls after 11010 ms: expected 4 to be greater than 10"), also without my hooks. The model has no opinion on it.
- The arithmetic of clocks, and two processes of one leader at once, which the simulator never produces.
- Real Durable Objects.
- A rule that is wrong in the model itself. Both directions trust it.

**Not done:** the five known survivors that do not apply to this copy, the existing failover *tests* against each mutant (I used their random harness only), and a patch for today's `runtime/`.
