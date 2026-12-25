# Agents that are forked, rolled back and restored

25 December 2026. Code, tests, all tables: [`experiments/agent-forks/`](../experiments/agent-forks/). Every number is **simulated** on the unmodified runtime, on the virtual clock. The agents are scripts and the rate of forks is my choice, so read the counts as a comparison.

## Verdict

**It is mostly a convention.** A copy of an agent must be told that it is a copy, take a new name, and throw away the money and the claims in its memory. That alone removed every task done twice and every cent used twice, with today's board and today's runtime. The price is that what the dead copy held is lost or late.

**There is also a small primitive, but it is not an elastic one.** A *pass* keeps an agent's money and claim in the object, and the agent keeps only its name. Copies then split it. It adds three things to the convention: a limit per family of agents, faster takeover, and part of the protection when nobody tells the copy. It costs a trip to the leader for each model call: 145 ms at the median, against 6. One plain object does the same job. I would publish it as an example and not put it in the runtime.

**Keys alone fix nothing here.** The runtime kept its whole contract in every run. It never promised to protect a caller from its own twin.

## Part 1: the damage

20 agents, 60 tasks, five regions, 2% of messages lost, node crashes, leader moves. Ten events per run and 10 seeds, so each cell is **per 100 events** (99 in one row). Elastic / plain. The plain object has a key table, which I added. A fork makes three processes of one.

| event | keys | tasks done twice | tasks under a shared lease | ¢ used twice | ¢ stranded |
|---|---|---:|---:|---:|---:|
| fork | step | 22 / 20 | 177 / 158 | 18,073 / 16,274 | 318 / 249 |
| | fresh | 184 / 188 | 74 / 76 | 2,521 / 2,583 | 1,577 / 1,381 |
| rollback | step | 7 / 11 | 107 / 122 | 3,048 / 3,606 | 312 / 227 |
| | fresh | 43 / 44 | 67 / 72 | 525 / 522 | 1,254 / 1,264 |
| restore twice | step | 19 / 27 | 176 / 172 | 12,007 / 11,592 | 378 / 405 |
| | fresh | 125 / 107 | 59 / 58 | 1,183 / 854 | 1,991 / 1,836 |
| kill after taking | either | 0 / 0 | 0 / 0 | 0 / 0 | 1,279–1,355 / 1,235 |

*Step keys*: the agent's name and a counter in its memory, as a replaying workflow engine makes them. *Fresh keys*: random, as a model writes them. Without events, every count is 0.

- **Elastic and plain are equally bad.** The damage is in what the agent believes.
- **Step keys are the worst choice for money.** Every copy asks with the same key and is given the same grant for as long as their counters stay in step. The object refused 1,290 calls after forks because one key came with two different calls.
- **Fresh keys are the worst choice for tasks.** `complete` tells the second copy "accepted", because it takes it for a repeat by the same agent.
- **With half the money**, forks pushed spending over the budget by 35% (step) and 10% (fresh; elastic), although the object never gave out a cent too many.
- **No task was left undone** while there was money. Tasks only came late: after 137 s with rollbacks, against 80 s without (elastic, fresh keys).

| count | does the contract promise to prevent it? |
|---|---|
| Units given out twice; one key with two answers | **Yes.** 0 in every run |
| Task done twice, shared lease | **No.** A finding about `SwarmBoard`: it knows agents by name, and two processes had one name |
| ¢ used twice, over budget | **No.** The contract limits what is *taken*. Two copies then spent the same cents |
| ¢ stranded | **No.** "No expiry for units a caller took and never used" is listed under *Not promised* |
| Too few tokens counted (26% missing after forks, elastic, fresh keys) | **No.** Copies report totals under one name, and the larger one wins |

**One trap in our own API.** `first: true` is a promise that the key was never sent before. A restored agent cannot know that. In a direct test, two copies in two regions did so with one key, and 24¢ were taken instead of 12. The contract allows it. The README should say: *a caller that can be restored must not use `first: true` for a key that it finds in its memory.*

## Part 2: the remedies

Elastic object, per 100 events: fork / rollback / restore twice.

| remedy | tasks done twice | ¢ used twice | ¢ stranded | s until the last task | the framework must supply |
|---|---|---|---|---|---|
| none (fresh keys), and keys with lineage: the same counts | 184 / 43 / 125 | 2,521 / 525 / 1,183 | 1,577 / 1,254 / 1,991 | 72 / 137 / 140 | nothing; for lineage, a name per incarnation |
| budget split by pass | 186 / 38 / 113 | **0 / 0 / 0** | 0 / 540 / 595 | 74 / 151 / 146 | the same, and a call at each fork and restore |
| lease per incarnation | **0 / 0 / 0** | 1,908 / 403 / 646 | 0 / 980 / 863 | 66 / 78 / 76 | the same |
| **empty hands** (convention) | **0 / 0 / 0** | **0 / 0 / 0** | 0 / 965 / 705 | 69 / 104 / 95 | a name per incarnation, and a signal "you are a copy" |
| **pass**: budget and lease | **0 / 0 / 0** | **0 / 0 / 0** | 0 / 520 / 561 | 70 / 85 / 75 | the same, and the call |
| pass, copy not told | 0 / 0 / 0 | 1,291 / 274 / 415 | 0 / 533 / 410 | 72 / 103 / 100 | randomness that is not in the snapshot |

- **Lineage keys** tell a sibling's call from a retry, but the sibling still holds the same money and task. They only make `first: true` safe: a key found in memory shows that it belongs to an older self.
- **The split budget** is a row per pass and one `quantity()` for the whole. `split` moves cents in one exclusive step, so children never have more than the parent had. An agent meant to spend 300¢ forked into 8: with the limit in its memory the family spent 2,400¢, with a split pass 288¢. With 32 copies each share was under the 12¢ that one call needs, and nobody could work.
- **What a dead child held** came back to its parent after 30.4 s, except its last draw. That is counted as spent, because the model call may have been billed.
- **The incarnation lease** moves the task to the restored agent in the same step. An older self is refused. Nobody waits 30 s for the lease, so the runs end sooner.
- **Without a signal**, each pass call carries the number of the last answer. A copy is caught at its first call with an old number, and given a pass of its own. It is late by one model call, so this is no hard cap: with half the money, forks still overspent by 8%. Two tasks were also done twice, in 100 double restores on the plain object: a copy made while `finish` was under way can hear the same "accepted".

A `split` takes 135 to 194 ms at the median (elastic), once per fork or restore. **Cost on the virtual clock**, waiting for money before a model call, p50 / p99 in ms:

| | elastic | plain | ¢ stranded per 100 kills, elastic / plain |
|---|---|---|---|
| reserve from the shared budget (today) | 6 / 512 | 83 / 394 | 1,355 / 1,235 |
| pass, one draw per call | 145 / 613 | 103 / 535 | 900 / 1,008 |
| pass, one draw for four calls | 0 / 405 | 0 / 219 | 1,392 / 1,776 |

A turn lasts 3 s, so 145 ms is 5%. With passes the elastic object is *slower* than the plain one.

**What `quantity()` lacks.** It exists once per field, not once per key. So a pass is a table row, and drawing from it is exclusive. [`each-quantity.patch`](../experiments/agent-forks/each-quantity.patch) (45 changed lines, tests included, not applied) allows `each(quantity())`. Then a draw is a merge: 5.5 ms at the median from Asia (one run, no faults), and siblings in five regions never drew more than the pass had, with lost messages and crashes, in 6 seeds. The runtime's simulator tests and 30 stress seeds pass on a patched copy. The 100 seeds and the mutants that `AGENTS.md` asks for were not run, nor workerd. A key's pool is never removed, so passes would pile up. It does not solve the lease. **I would not merge it** until somebody needs budgets per agent in several regions.

## Part 3: is there a primitive?

It would be *an allowance that agents can split, and that survives forks if the framework says when one happens.* Without that signal it limits the damage and does not prevent it. A fork between taking and using cannot be seen by any object.

| system (from the surveys) | what it does | in the terms above |
|---|---|---|
| Durable execution (Temporal, Restate) | Replays recorded steps. A side effect still needs a key if it ran before its result was recorded ([landscape](../research/landscape.md)) | Step keys. Sound if one executor is alive and repeats the same choices. My agents choose anew after a restore, as a model does |
| Agent frameworks (ACRFence, 2026) | None of twelve enforces exactly-once effects at the tool. Ten of ten restores committed twice. ACRFence itself records calls, and decides after a restore which are repeats | Fresh keys. Its fix is the "told" signal, at the tool |
| Firecracker | Gives each resumed machine a new generation number | Exactly the signal that the convention needs |
| Telescript permits (1994), macaroons (2014) | A permit caps what a program may use. The holder can narrow a macaroon, but a total needs shared state | The pass. A token that can be copied cannot hold a budget |

The frameworks lack the signal more than the store. Whoever offers `fork()` should also offer `onFork(newName, parentName)`.

**What I would do**

1. Write the convention into the runtime's README, with the `first: true` warning.
2. Repair `SwarmBoard`: name the holder per incarnation, and let `complete` tell "accepted now" from "accepted before".
3. Keep `PassBoard` as an example, and stop there unless a framework with real forks asks.

## What is weak here

- **The signal is assumed perfect, and the agents honest.** A pass does not stop a program that calls the model without drawing.
- **Forks here share the work by accident.** An agent forked on purpose, to try one task three ways, wants a shared lease and one winner. I did not build that.
- **My first `PassBoard` had a bug.** It kept two clocks for one lease, so a clean-up could free a task that another agent held. The counts showed it. The object has 177 lines of code, and that is the real price of the primitive.
- The ACRFence and Firecracker statements come from our surveys, which read those sources in part.
