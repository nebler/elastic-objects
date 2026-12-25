# Can the class of a method be derived?

25 December 2026. Code, tables and commands: [`experiments/conflict-table/`](../experiments/conflict-table/). Counts are from exhaustive or sampled runs on the runtime's own fields. Latencies are **simulated**. Nothing was deployed.

## The answer

**Yes for almost every method, and it is not worth a `derive` command.** Of 121 methods in 35 objects, the derived class equals the author's label for 102. In the atlas, the examples and the product, no method that users wait for has a stricter label than it needs. One label nobody had doubted is wrong. But about 35 lines that only look at which handles a method uses give the same class as the whole table for 114 of the 121. The typed fields have already done most of what Hamsaz does.

**Build neither the command nor a failing check on derived classes. Do two small things instead:** a warning from the handles, and one more kind of run in `explore`.

## What the table says

Two calls conflict if two copies that run them apart end up different for ever, in a state that no order gives, or with a broken rule. Both must then be exclusive.

| | methods | which |
|---|---|---|
| label agrees | 102 | among them every exclusive that atlas users call: `bid`, `trade`, `claim` |
| exclusive, could be weaker | 8 | below |
| `sees: "acknowledged"`, plain exclusive would do | 6 | four refills and sweeps, `SpendBudget.settle`, `Poll.closeExact` |
| labelled too weakly | 5 | 3 wrong on purpose, 1 real mistake, 1 false alarm |

**Stricter than needed (8).** Four write nothing: `Allowance.page`, two checks of the naive baseline, one test method. Two only take and put (`Central.reserve`, `Central.settle`): that object is central on purpose, as a baseline. Two write the same value every time: `Reactions.close` and `TripDoc.lock`.

**Latency left on the table: none for users of the atlas.** An operator's `close` takes 104 ms from Europe and 190 from Asia, against 3.5 as a merge. A refill with `sees` takes 196 to 380 ms, against 6 to 189 without (p50, simulated on the atlas's clock, leader in us-east). A cron job makes that call. The baseline's `reserve` falls from 102 and 190 ms to 5.5, but its p99 becomes 139 and 294 ms, because units must travel.

**The real mistake: `settle` in `experiments/allowance-bench`.** Shortest run, after `reserve(2)` of 5 units:

```
copy A:  settle({ held: 2, cost: 1 })   gives 1 back
         reserve({ units: 2 })          true
copy B:  settle({ held: 2, cost: 4 })   needs 2, is told "none", writes overrun: 2
```

In every order of these calls there are enough units, so `overrun` should be 0. The 1 that came back had not reached B. A quantity may say "none" too early, and the runtime documents that. This method writes the "none" down for ever. On the runtime's simulator it went wrong in 118 of 300 runs built to provoke it. `explore` does not find it, because it only tries pairs of copies that know the same, and no rule is stated. The product in `products/allowance` settles at the leader and is not affected.

**The false alarm: `Allowance.reserve`.** Just after a refill period ends, a copy can stamp a hold with the old period, which no order gives. The books still balance, and the author's comment allows it. `explore` reports it too, once the refill is switched on; the product's own test runs it without.

**Shortest failures of the three that are wrong on purpose:** `PromoWrong.claim` and `OnePerUser.buy`, the same user twice; `ReactionsWrong`, one `react` and one `close`. Two calls each.

## Where the answer depends on a rule that nobody stated

- **All six `sees` labels, and `lock`.** `sees` makes a method hear every *acknowledged* write. Writes still under way stay unseen, so it never prevents a state that a plain exclusive allows. It only decides *when*. "After `lock` returns, nobody adds" and "the tally has every acknowledged vote" are rules about time. `rule: (s) => boolean` looks at one final state and cannot say them.
- **`page`.** The exporter pages and then calls `forget`. That its pages are complete is written nowhere.
- **The naive `check`.** Its real rule, spend below limit, is not stated, and the object breaks it even with one leader.
- **In general:** 34 pairs without a conflict can still be out of real-time order. If all had to be in order, `buy` would be exclusive.

**The rules that are stated changed no class.** 14 objects have one. No conflict was found by the rule alone: the state was already one that no order gives.

## The solver

I encoded `TicketSale`, `SwarmBoard`, `Poll` and the benchmark's allowance for Z3, and asked the same questions for *all* states and arguments.

- **It agrees with testing on all 43 pairs:** 32 proved safe, 11 conflicts, none undecided. For two of the conflicts it saw one more kind of damage, because my pool of arguments was too small (two *different* tasks completed at once lose a count).
- **Pairs are not enough, for either method.** Both call `Poll.closeNow` safe next to itself. It is not: if one copy has heard one more vote, the copies keep different tallies for ever. With one copy a call ahead, both find it, and the `settle` mistake as well. Hamsaz-style tables of pairs from a common state miss this.
- **What I wrote by hand.** Once for all objects: 225 lines for fields, joins and questions. Per object: 8 to 48 lines of encoding, 7 to 26 to translate states and answers, a `shape` of facts about reachable states, and some cuts (three tasks, no texts).
- **Can an agent write it?** One did: me, for four objects, and the comparison with the code found no error in what I first wrote. That is a small sample, and `products/allowance` (381 lines, loops over logs) is not in it. I would not expect that one to be short.
- **How to check the encoding.** Run random calls in both and compare states, joined states and answers. Four encodings matched over 300 random steps each, and all 14 mistakes that I planted were noticed. One of them (about a repeated `complete`) was missed until the generator repeated calls on purpose. So this is a test and not a proof.
- **The npm package is not solid.** It crashed once and gave one wrong answer about plain numbers. I could not repeat either or prove the cause. A build must not depend on it.

## Verdict

**What the typed API already rules out.** 50 of the 57 conflicting pairs are between methods that write a register or a table, or drop log records. Those cannot be labelled `merge` at all. The other 7 pairs belong to the five "too weak" methods, and in all but `settle` the merge decides from, or stores, a `peek`. That is the word `AGENTS.md` already tells reviewers to look for.

| idea | verdict |
|---|---|
| a `derive` command | **No.** It would repeat the handles for 114 of 121 methods, and be wrong or silent about intent for the rest |
| fail the build if a label is weaker than derived | **No, not as a new thing.** `explore` in a test does it today. Of the 2 unplanned alarms, 1 was false |
| warn from the handles | **Yes, about 35 lines** and a few sample calls. An exclusive that writes nothing, or only uses operations that commute. It would name 6 of the 8. It must stay a warning: 5 of those 6 are meant |
| `explore`: one copy a call ahead | **Yes.** It is the only thing here that found a mistake nobody knew |
| a solver in the runtime | **No.** It found no method that testing missed |

**What an author would have to add for more:** small pools of arguments (they exist for `explore`), sometimes a start state (without one, the table called `Allowance.forget` a merge), and rules about time, such as "no `addTodo` succeeds after `lock` has returned". Only the last could justify `sees` or a needless `exclusive`, and no field or handle can guess it.

**One hint for authors, worth a line in the README.** Five exclusives are exclusive only because of the field they write: `addTickets`, `Reactions.close`, the lab's `refill`, `Naive.record` and `Stock.put`. With a `counter` or `max` instead of a `register` they can be merges, at the price of not returning the new total. The table and `explore` accept all five.

## Reasons to doubt this

- **"No conflict" means none found.** Five objects were too large to walk to the end, and runs with a copy ahead were sampled.
- **The objects are the project's own**, mostly by authors who knew the rules for choosing. Labels by strangers may be worse. The numbers say nothing about them.
- **I chose the arguments, and judged the differences.** The reasons are in `results/methods.csv`, one line each.
- **Two copies only**, no crashes and no lost messages. `runtime/test/stress` covers those.
- **Three objects are the same ticket sale**, so 121 counts a few methods three times.
