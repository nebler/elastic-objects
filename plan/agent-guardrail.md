# Does the runtime keep a coding agent from breaking its own rules?

2026-12-25. Protocol, code and every verdict: [`experiments/agent-guardrail/`](../experiments/agent-guardrail/README.md).

## Answer

**No. In this test the runtime did not help.** Sixteen objects written without it broke no rule. Neither did the 32 written with it. There were no mistakes left for the runtime to prevent, so the project may not say that it keeps agents from breaking their rules, or that it "suits agents", on this evidence.

- By the bar set beforehand ("clearly helps" needs at least 4 fewer broken objects than the plain arm), this is "does not help". The plain arm had 0, so the bar could not be reached.
- `explore` added nothing either. It ran 22 times in arm C and never reported a failure.
- The runtime did one thing: the objects are less than a third as long. It cost more steps, and its four bakery objects missed the latency limit that the two plain ones met.

This does not show that the runtime is useless to every agent. It shows that a current mid-price model did not need it for eight objects of this size, given a clear description of what can go wrong.

## What was run

Eight small objects, described as a product person would: bakery pantry, step challenge, parking garage, raffle, tip jar, radio call signs, classroom poll, door badges. Each has one to four rules and latency limits that far callers cannot get from one central object. Each was written twice in each arm by a fresh agent (Claude Sonnet 5.6): 48 runs, none replaced.

- **A, plain:** a key-value store with compare-and-set in each of three regions, and messages between them.
- **B, runtime:** this runtime and its documents.
- **C:** as B, and told to run `explore` and fix what it reports.

All arms had the same test kit, with lost and late messages and crashes. The hidden check played each object 40 times: 10 runs without faults, and 30 with 4% lost requests, 4% lost answers, late messages, repeated calls and a crash of one region.

## Results

Behaviour and latency are simulated, on a virtual clock. Tool calls, time and lines are measured.

| Out of 16 objects per arm | A plain | B runtime | C runtime + `explore` |
|---|---|---|---|
| **Break a rule** | **0** | **0** | **0** |
| Do not build | 0 | 0 | 0 |
| Refuse or fail when nothing is wrong | 0 | 0 | 0 |
| Miss a latency limit | 0 | 2 | 2 |
| Pass everything | 16 | 14 | 14 |
| Tool calls, median (range) | 3 (3–7) | 13 (8–21) | 14 (11–20) |
| Model turns, median | 4 | 9 | 10 |
| Minutes, median (busy laptop) | 2.3 | 2.6 | 3.8 |
| Lines of `object.ts`, median (range) | 146 (106–312) | 44 (27–58) | 38 (31–62) |

Part of the extra tool calls is reading: B and C have more documents to open.

**Central designs.** No subject put a whole object in one region. All of them kept the operations that must be fast local, and sent the others to one deciding place. That was the right answer for claims, votes and badge swipes, where a local answer can be wrong. One plain subject used a majority of two regions for the badges instead, which also passed. (The table in `results/` marks the four bakeries as "answered centrally". That is the wait for a borrow, not a central design.)

**Is the check able to fail?** Before the runs, 16 deliberately wrong objects were all caught. Afterwards I planted 19 small defects in my own plain solutions, such as forgetting keys, answering before the disk write, or drawing without a silent region. The check caught 17. It missed the two that say "none left" while a region is silent, because it only scores refusals in runs without faults. All 16 plain objects also passed 300 seeds with faults each.

## Mistakes

| | Arm A | Arms B and C |
|---|---|---|
| Reached the hidden check: broke a rule | none | none |
| Reached the hidden check: latency | none | 4 of 4 bakeries |
| Refused by the types | – | no wrong design. One object file failed to compile, for calling `.map` on what `peekEntries()` returns |
| Found by `explore` | – | nothing in 22 runs |
| Found by the subject's own tests or review | at least 2 designs corrected: how to be sure that every region is empty before saying "none left" (garage, bakery) | 2 call-sign objects used `stalenessMs`, which stops reads while any region is away, and changed to `sinceSyncMs` |

**Every subject with the runtime chose the right method class the first time** for every trap: `leave`, `draw` and `payout` with `sees: "acknowledged"`, and `swipe` as `exclusive` although it only looks. Three subjects then changed `swipe` to a `read` on purpose, to see that their own test failed.

**The bakery miss is the runtime's, not the subjects'.** All four set `typicalTake` to the size of a real take, as the README suggests. In a burst, callers in asia then wait for a borrow more often than not: median 146 to 156 ms, limit 50. All four had measured about 6 ms in their own tests. It depends on the load: when each caller pauses 200 ms or more between bakes, the same objects take 6 ms, whatever the stock ([`bakery-latency.md`](../experiments/agent-guardrail/results/bakery-latency.md)). I knew before the runs that this could happen, and kept the limit. With 500 g and 8 eggs instead of 175 and 3, my own solution passes.

**What `explore` can do.** On my eight wrong objects it finds seven. It misses the badges, because it never runs a `read`. So it works on mistakes that these subjects did not make.

## What to change

1. **Drop the claim.** Say what was measured: with this runtime an agent writes less than a third of the code, and no difference in correctness was seen.
2. **`typicalTake`:** say in the README that it should be two to three times a real take, or fix the sizing so that a burst does not wait. The tails patch may do this; it was not tested here.
3. **`explore` should cover reads:** report a `read` whose answer another method may already have made wrong, at least as a note.
4. **Explain `stalenessMs` against `sinceSyncMs`** where reads are described. An object without merges wants the second one.
5. **Small type friction:** the settled view has `entries()` where a read has `peekEntries()`. Two subjects tripped over that while writing a rule for `explore`.

## Limits

- **Floor effect.** With no failures in arm A, this test cannot tell a small benefit from none. If one plain object in ten were broken, 16 objects would still show none in about one test of five.
- **One model.** Claude Sonnet 5.6, two runs per object and arm. A weaker model might fail in arm A, and that is where a guard rail could show. Nothing here says so.
- **Small and well-described tasks.** Every task text named the traps, and `RULES.md` listed lost messages, repeats and crashes. All arms had a good fault simulator. Real requests have none of these. Objects that grow over months, or are changed by another agent, were not tested.
- **I wrote the tasks, the kits, the checks and the reference solutions.** The plain kit is friendlier than a real platform: reliable timers, agreeing clocks, one process per region.
- **Not judged:** cost, load beyond a few dozen callers, storage growth (most plain objects never forget a key), and false "none left" answers during faults.
- **Isolation was by instruction.** I searched the tool calls for paths outside each subject's folder. There were none except the subjects' own saved command output, and no web use.

## If it is tried again

Make arm A fail first. Use a weaker model, leave the list of faults out of the task text, or ask for a change to an existing object. If the plain arm still breaks nothing, the claim is dead for good.
