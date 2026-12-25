# See more: does the harness hear what callers hear, and do smarter schedules help?

Work of 2026-12-25 on top of `5a8b2b5`. The patch, the commands and all results: [`experiments/see-more/`](../experiments/see-more/README.md). Everything is measured on the simulator, on one busy laptop, and counted in seeds; one check ran in local workerd. `runtime/` is unchanged.

## Answer

- **New defects: yes, small or latent ones.** Told the truth about errors, the harness shows four ways in which the runtime says "did not run" about a call that ran, and a fifth that depends on the platform. The worst makes the router itself run a call twice. Two more defects turned up on the way. The ordinary paths hold: with today's store, typed fields and `call`, only finding 3 can be met, and the contract allows that one.
- **Smarter schedules: one helps, moderately.** Faults aimed at the moment after a write or before an answer needed 397 runs for the sample instead of 509. They did not kill more: 54 of 60 each. A PCT-like scheduler was worse than random. Coverage-guided replay was as good as random.
- **The known survivors mostly stay.** `pct` and `aimed` each killed one that random did not, once in 40 runs.
- **Default: random and aimed in turn.** The patch does that.

## 1. The hidden error

**Where the text was lost.** In seven places the tests knew less than a real caller, or excused a wrong "no".

| Place | What a real host does | Now |
|---|---|---|
| A node restarts itself (`sim.ts`, `fatal`) | Everybody who waits for it gets the text of the error | The same. Checked in local workerd: the text arrives, the property `ran` does not |
| An error crosses between nodes | Only its text survives | The same. The simulator passed the object with all its properties |
| The platform refuses a message as `overloaded` | `do.ts` turns that into `ran: "no"` | A new fault |
| Errors in a tick, or inside a node whose peers cope | Hidden there too | `TypeError` and the like fail the run |
| Failed writes | – | Hidden among thousands of failed reads: only about ten writes failed in 40 seeds. Now they have their own rate |
| A caller who is told "no" | May forget the call | The harness mostly repeated the call, so a later run went unnoticed. Now many callers give up |
| Calls of which a second message was under way | – | They were excused from the check. Now only runs after the call was sent are |

**What fails now.** With the new checks the harness still passes 60 seeds, 1 to 60, with each scheduler (the open findings below are switched off by default). Five things fail when switched on (`STRICT=...`). Each breaks "`ran: "no"` means it never ran and never will".

| # | What the caller sees | Verdict | Seeds | Shortest schedule (`repro/no.mts`) |
|---|---|---|---|---|
| 1 | **A write fails with a text that holds a code, and the runtime trusts it.** With `retired`, the router itself repeats a call without a key: it runs **twice**, and the answer is `ok` | **Real defect, latent.** No host in the repository throws such a text today. The vault store of the failover patch does: this is the `Superseded` error | 20, 24, 27 (of 1 to 30) | One call, one failed write that landed |
| 2 | **One call's `join` throws, and the others are told that they did not run.** | **Real defect today**, but it needs a `join` that throws. Typed fields should not; hand-written ones can | 104, 120, 160 (of the 20 seeds 8, 16 ... 160) | Two calls at the same moment |
| 3 | **After `destroy`, a repeated call with a key is told "no", though it had run** | **The contract contradicts itself.** Invariant 9 forbids it, `CONTRACT.md` allows it ("if there is no object"). The router says `unknown` if it learns of the end one step later | 9 of 40 seeds, first 2 | Lost answer, `destroy`, repeat |
| 4 | **`sequence` tells "no" about a repeated step that had run**, if the leader is moving. `call` turns this "no" into `unknown`, `sequence` does not | **Real defect, small.** Only the untyped router has `sequence` | None in 40 | Lost answer, a move that hangs for 3 s, repeat |
| 5 | **A message with `first: true` arrives twice.** The node runs it, restarts, cannot read its disk, and refuses the second one | **Depends on the platform**: only if it delivers one RPC twice and returns the second answer. Known (`assurance.md`, 5.5) | 4 of 40 seeds, first 6 | One message twice, one restart, one failed read |

**6.** Another one came out behind number 2. With 2 fixed, seeds 120, 128 and 160 still lost or doubled acknowledged calls. The runtime restarts a node if `join` breaks `state`, but not if it breaks the writes that wait for the next gossip (`copy.ts`, `applyDelta` and `joinAll`). With a restart after every throwing `join`, all three passed. Low severity.

**7. A rejection that nobody handles.** A retired leader that restarts in the middle of a move stops its successor in the background. If its last write fails, the error is unhandled (`leader.ts:305`). On a real host that is probably only a line in the log. `fork` found it; one `.catch` closes it.

**Noise.** Three alarms were mistakes in my new checks. I found no defect in the reference model.

**Fixes that I tried on a copy.** For 1 and 2: remove the marks `[elastic:...]` from every text that a node dies with (`journal.ts`, `replica.ts`: two lines). For 3 and 4: answer `unknown`, as `call` does elsewhere (`client.ts`). Then schedules 1 to 4 give the right answer, and seeds 20, 24, 27 and 104 pass. In the old simulator schedule 1 shows nothing wrong.

## 2. Schedules

Measured with mutants. The sample (30 of the 144 outside `known.mjs`, drawn with a fixed seed) and the budgets were fixed before the first mutant ran. The unbroken runtime passed 60 runs with each scheduler.

| Scheduler | What it does |
|---|---|
| `random` | As before |
| `pct` | Each link and each disk has a fixed random speed. At a few random moments one of them becomes the slowest |
| `aimed` | Crashes and lost answers right after a write has landed, or right before an answer leaves. Rare kinds of message are hit as often as common ones |
| `fork` | Coverage-guided. It repeats a seed exactly up to a moment when a node was in an unusual state, then goes on with other dice and a fault |

**The sample, at most 30 runs per mutant:**

| | random | pct | aimed | fork |
|---|---|---|---|---|
| Killed, of 30 | 29 | 28 | 27 | 29 |
| Runs spent | 193 | 318 | 193 | 185 |
| Sooner / later than random | | 7 / 15 | 15 / 5 | 4 / 2 |

After I had seen this, I repeated `random` and `aimed` with other seeds:

| Killed / runs spent | random | aimed | in turn |
|---|---|---|---|
| Seeds from 1 | 29 / 193 | 27 / 193 | 29 / 188 |
| Seeds from 1001 | 25 / 316 | 27 / 204 | 26 / 221 |
| Both | 54 / 509 | 54 / 397 | 55 / 409 |

- Over both, `aimed` was sooner 27 times and later 8 times. That is unlikely to be chance.
- `aimed` never killed `doubt-forgotten` and `destroyed-says-no`; random did, once in two tries. So `aimed` should not replace random. ("In turn" is computed from the same runs. That is exact: a run depends only on its seed and scheduler.)
- `pct` turns priorities into delays, or every timeout would expire. So it lacks PCT's guarantee, and fewer calls fit into a run.
- `fork` starts to replay after six runs, when most of this sample is dead. This test says little about it.

**The 15 known survivors, at most 40 runs each.** Twelve survived everything. The three others are "gaps" in `known.mjs`: `outdated-read` fell to random in run 15 (and to `fork` with the same seed), `init-answer-needed` to `pct` in run 7, `merge-after-final` to `aimed` in run 39. One kill each is luck, not a method. The gaps stay in `known.mjs`.

## 3. What no schedule will find

A schedule only helps if a check looks. I wrote eight edits that make the runtime plainly worse, and ran the harness on them (15 seeds, `random`).

| Kind | Example | Noticed? |
|---|---|---|
| Cost | An idle copy gossips at full speed instead of once per heartbeat | No |
| Use of copies | A copy forwards every merge to the leader: correct, and copies are pointless | No |
| Speed | Each merge waits 40 ms for nothing | No |
| Policy | The leader never starts a copy by itself (the harness starts them) | No |
| State growth | Keys are never forgotten | No |
| Empty bounds | Every read claims to be an hour older than it is | No |
| Error codes | Nearly every failure has the code `unreachable` | No |
| Availability | A copy refuses about every fourth merge for no reason | Only in run 15, by the check that all works once it is calm |

These need a budget, not a schedule: messages per call, merges that stay local, refusals per call, table sizes, a largest honest age.

By reading, not tried:

- **Errors swallowed inside a node.** `gossip()` catches everything, so a `TypeError` there looks like a silent leader.
- **Clock drift.** Clocks here are wrong by a constant. One that runs slow by more than the 10% that the lease allows would sell too long.
- **The disk and the host.** A confirmed write that is gone after a restart, or two living instances of one node, are never tried.
- **The shared idea of what is right.** Finding 3 was an exception in the harness, because the contract says so.

## What I would do

1. Apply the patch, and fix 1, 2, 4 and 7. Then delete their names from `strict` in `harness.ts`.
2. Fix 1 before the failover patch is merged.
3. Decide finding 3. I would answer `unknown`, and change the sentence in the contract.
4. Add budgets for the blind spots.

**Not done.** No campaign over all 159 mutants with the new default. The findings were not reproduced on workerd, only the assumption behind 1 and 2. Random runs did not find 4 in 40 seeds. The scheduler comparison took 49 minutes of CPU; part 1 is not counted in that.
