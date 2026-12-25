# What happens to a shared object when its callers are forked, rolled back and restored?

The answer is in [`plan/agent-forks.md`](../../plan/agent-forks.md). This directory holds the experiment behind it. Every number is **simulated** on the runtime's virtual clock. The agents are scripts: no LLM is called, and nothing is deployed.

## Run it

```sh
cd experiments/agent-forks && npm ci
npm run typecheck && npm test       # SEEDS=2; the patched-runtime tests are skipped without ./setup.sh
npm run small                       # four small questions, seconds
npm run damage -- plain             # Part 1. `plain` takes a minute or two
npm run damage -- elastic           # 10 to 30 minutes on a busy laptop, like every elastic set but `cost`
npm run remedies -- plain           # Part 2; also `elastic`
npm run tight -- plain              # forks with half the money
npm run cost -- plain               # latency, with one or four turns paid per draw
npm run show -- remedies plain      # a result file as a table

./setup.sh                          # the runtime at commit 5a8b2b5 plus each-quantity.patch, in build/
npx vitest run tests/purse.test.ts
```

`SEEDS=n` changes the number of seeds (default 10). The same seed gives the same run.

## The setup

20 agents in five regions share 60 tasks. A task needs 4 to 8 turns of about 3 s. A turn costs 2 to 12 cents, and 12 must be set aside before it. Between 10 s and 50 s into the run, 10 events hit agents picked at random. One run has one kind of event.

| event | what happens |
|---|---|
| fork | one process becomes three, with equal memory; the copies start in random regions |
| rollback | the process ends; its memory as of 5 to 40 s ago starts again |
| restore twice | the same, and two processes start from that memory |
| kill | the process dies at the moment when it is given a task or money |

An agent's memory is one plain value: its name, its next key number, its wallet, the task and fence it holds, and the call it is waiting for. That call is written down before it is sent. The object is never rolled back.

**Faults, all the time, both objects:** 2% of messages lost, half of them after the call has run. *Elastic*: a random node crashes about every 8 s for up to 0.5 s, and the leader moves about every 20 s. *Plain*: the object is unreachable for up to 0.5 s about every 8 s.

**The plain version** is `examples/agent-swarm/plain.ts`. That file loses no messages and ignores keys, so I added a key table, lost messages and outages around it (`src/world.ts`). Without a key table it would have looked worse for a reason that has nothing to do with forks.

**Copies start at 2 calls a second** instead of 10, so that 20 agents get a copy in each region.

## The rules compared (`RULES` in `src/agents.ts`)

| name | keys | money | lease held by | the copy is told |
|---|---|---|---|---|
| step keys | name + counter in memory | in the agent's memory | agent name | no |
| fresh keys | a new random id per call | memory | name | no |
| lineage keys | incarnation + counter | memory | name | yes |
| split budget | lineage | pass in the object | name | yes |
| incarnation lease | lineage | memory | pass | yes |
| empty hands | lineage | memory, thrown away by a copy | incarnation | yes |
| pass | lineage | pass | pass | yes |
| pass untold | fresh | pass | pass | no; found by an old call number |

The first three and *empty hands* run on the unmodified `SwarmBoard`. The others run on `PassBoard` (`src/pass-board.ts`), which is that board plus passes, on the unmodified runtime.

## What is counted (`count` in `src/agents.ts`)

An observer that forgets nothing (`src/truth.ts`) records what each process was told and spent.

- **done twice**: "accepted" heard for a finished task, beyond the first. Each is a licence to publish the result
- **done, unheard**: done on the board, but no process that heard so is left
- **shared lease**: two or more processes worked under one fence number
- **stranded**: cents that left the budget and were neither used nor returned. With passes, the last draw of a dead holder is in here: the object counts it as spent, because it may have been
- **used twice**: cents used or returned beyond what was taken
- **repeated turns**: money spent on a turn that somebody had done already. Part of it is unavoidable: a rolled-back agent has lost its work
- **contract broken**: units do not add up, or one key got two answers

## Files

- `src/agents.ts`: agents, events, rules, counts. `src/world.ts`: the two hosts and the faults
- `src/pass-board.ts`: the object with passes. `src/small.ts`: the small questions
- `each-quantity.patch`: a quantity per key, against `5a8b2b5`, **not applied**. `src/purse.ts` uses it
- `results/*.json`: sums over the seeds, and latencies

## Limits

- The agents obey: they stop when refused, and report their real cost.
- Forks, 3 siblings, 20 agents, ages of snapshots and the event rate are choices, not data from real agents. Read the counts as "does it happen, and how does it compare", not as rates to expect.
- A copy is told at once and without error in the "told" rows. A framework that forgets to tell is the "untold" row.
- In `PassBoard` every claim looks at every pass and task. That is fine for hundreds.
