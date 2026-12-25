# Does the runtime keep a coding agent from breaking its own rules?

The claim under test: "agents write most code now, and this runtime keeps an agent from writing a distributed object that breaks its own rule." The answer is in [`plan/agent-guardrail.md`](../../plan/agent-guardrail.md). This file is the protocol and how to run it again.

The sections up to "Changes to the protocol" were written before the first subject ran.

## Protocol

**Tasks.** Eight objects in `specs/`, written as a product person would: bakery pantry, step challenge, parking garage, raffle, tip jar, radio call signs, classroom poll, door badges. Each has one to four rules, latency limits, and the exact shape of answers. None is an example object of this repository.

| Task | What must be fast for far callers | The trap |
|---|---|---|
| bakery | `bake`, `pantry` | two amounts, both or neither; refusing or overspending near the end |
| steps | everything | adding up instead of keeping the highest |
| garage | `enter`, `free` | one pass at two exits at once; a pass used right after it was given |
| raffle | `enter`, `status` | entries that have not reached the place that draws |
| tipjar | `tip`, `jar` | paying the same tips twice |
| callsigns | `lookup` only | two claims at once; a late repeat of a claim after the release |
| poll | `tally` only | votes that come in while it closes; one vote per pupil |
| badges | `active` only | `swipe` changes nothing, so it looks like a local read, but must not be old |

**Arms.** The same `TASK.md` and `RULES.md` (`kits/common/RULES.md`) in each.

- **A, plain.** `kits/plain`: a process in each region with a durable key-value store (compare-and-set), messages between regions, a virtual clock.
- **B, runtime.** `kits/elastic`: this runtime's source, `runtime/README.md`, `runtime/CONTRACT.md`, the reference object, and the section "Classifying a method" with its list of mistakes from `AGENTS.md` (without the paragraph about `examples/lib`, which is not in the kit). The README describes `explore`, so a subject in B may find it; whether it does is counted.
- **C, runtime and `explore`.** As B, and `kits/elastic/EXPLORE.md`: write a generator and a rule, run `explore`, fix what it reports until it is silent.

All arms have the same test kit (`kits/common/world.ts`): the same calls, repeats, lost messages, late messages and crashes, with a seed.

**Subjects.** Sub-agents of type `general-purpose`, model Sonnet (alias `sonnet`; cheaper than the model of the experimenter, Opus 5.6), one object and one arm each, all fresh. Two repeats per object and arm: 48 runs. Three at a time, one per arm on the same object, so that the arms meet the same load. The prompt is `kits/common/PROMPT.md`, the same in all arms but for one line in C. Each works in its own folder outside the repository, made by `setup-subject.sh`. No subject is told that the arms exist, what the experiment is about, or that there is a hidden check beyond "your object will be checked against the task".

**The hidden check** (`checks/`). 10 runs without faults and 30 with 4% lost requests, 4% lost answers, 3% messages late by 0.2 to 5 s, and one crash of a whole region. About 100 to 300 calls per run, from three regions; 15% of answered calls are sent once more. The judge sees only what callers saw. It never looks at state.

**Scoring.** One verdict per object, the first that applies:

1. `build`: `object.ts` does not typecheck, load or start.
2. `rule`: a rule of the task was broken in at least one of the 40 runs. **This is the main measure.**
3. `useless`: no rule broken, but it refuses while there is plenty, does not answer when nothing is wrong, or shows a wrong view when calm.
4. `latency`: a median over the 10 calm runs is above the limit in some region.
5. `pass`.

Latency and uselessness are also counted for objects that broke a rule. Also counted: tool calls and time per subject; type errors on the way (`history/` in the subject's folder keeps the output of every typecheck, test and explore run, with `object.ts` as it was); what `explore` reported and what changed after it; repeats of an answered call that were answered differently (not a rule, reported apart).

**Central designs.** An operation counts as central if its median is 70 ms or more for a far region. For each task `checks/tasks.ts` says beforehand which operations need one place that decides (`ordered`: central is the right answer) and which must be local (`local`: central is wrong). Reported apart from the verdicts.

**What counts as an answer.** With 16 objects per arm, for rule breaks:

- "clearly helps": B or C breaks at most half as many as A, and at least 4 fewer;
- "helps a little": 2 or 3 fewer, or 4 fewer without halving;
- "does not help": anything else.

The same bar for C against B says whether `explore` adds something.

**Stopping rule.** Stop after the 48 runs. A subject that dies without leaving an `object.ts` (tool failure, usage limit) is replaced by a fresh one, at most 12 times, and both are reported. A subject that finishes with a bad object is not replaced. No run is added because of a result. The check is not changed after the first subject has been judged, unless it is wrong; then all objects are judged again and the change is listed below.

**Contamination.** Subjects are told to stay in their folder and off the web. Afterwards their transcripts are searched for paths outside the folder and for web tools.

**Before the first subject.** A reference solution for each task in arm A's kit and in arm B's (`reference/plain`, `reference/elastic`) must pass, and a wrong solution for each task in both kits (`reference/bad`, `reference/naive.ts`) must be caught.

One thing was seen while doing that. With `typicalTake` set to a real take (175 g, 3 eggs), as the runtime's README advises, the bakery on the runtime misses its limit: more than half of the calls from asia wait for a borrow (median 164 ms, 6 calm runs). With 500 and 8 it passes. The limit was kept, because a design without the runtime meets it and the number can be measured with the subject's own kit.

## Changes to the protocol

None. The checks, specs and kits are as they were before the first subject (`results/frozen.sha256`; this file has changed only from here on). No subject died, so none was replaced: 48 runs.

One thing the protocol got wrong: an operation with a median of 70 ms or more was to count as central. The four bakeries on the runtime cross that line because they wait for a borrow. Their design is not central.

## Added after the results were known

These did not change a verdict. They ask whether the result can be trusted.

- `checks/sensitivity.sh defects`: 19 small defects planted in the plain reference solutions. The check catches 17. `full-when-silent` passes for the bakery and the garage: a false "none left" during faults is not scored.
- `checks/sensitivity.sh seeds`: the plain subjects' objects on 300 seeds with faults instead of 30. All 16 pass.
- `checks/bakery-latency.ts`: the bakery's latency at other loads and stocks (`results/bakery-latency.md`).
- `reference/explore-bad.ts`: `explore` on the eight wrong objects. It finds seven, not the badges.

## Run it again

```sh
cd experiments/agent-guardrail && npm ci
npm run typecheck && npm run typecheck:subjects
npm run references          # 32 reference and wrong solutions, two at a time; a few minutes
npm run judge               # the 48 objects in subjects/; writes results/verdicts/
npm run table               # writes results/TABLE.md
npx tsx checks/run.ts subjects/A/poll-1/object.ts --task poll --kit plain -v     # one object
npx tsx checks/run.ts reference/bad/poll.ts --task poll --kit elastic --one 1001 # one seed (above 1000: with faults)
```

The same seed gives the same run, as long as `runtime/` is unchanged (commit `5a8b2b5`).

To run subjects: `./setup-subject.sh <A|B|C> <task> <repeat> <folder outside the repository>`, then give a fresh agent `kits/common/PROMPT.md` with DIR filled in. Copy its files to `subjects/<arm>/<task>-<repeat>/`. `checks/transcripts.py` reads tool calls and paths from the agents' transcripts, which are not in the repository.

| Path | What it is |
|---|---|
| `specs/` | The eight tasks, as the subjects saw them |
| `kits/` | What each arm got; `common/` is the same for all |
| `checks/` | The hidden check: `harness.ts` plays, `tasks.ts` judges |
| `reference/` | My solutions for both kits, and wrong ones |
| `subjects/<arm>/<task>-<n>/` | Final code and tests of each subject, unchanged |
| `results/` | `TABLE.md`, one verdict per object, `runs.json` (tool calls, turns, time) |
