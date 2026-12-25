# The failover model and the failover code, checked against each other

The Blood model in [`../blood-failover`](../blood-failover/README.md) and the TypeScript patch in [`../failover`](../failover/) describe one protocol. Until now a person compared them by reading. This directory compares them by running, in both directions. The findings are in [`plan/trace-check.md`](../../plan/trace-check.md). Nothing here changes `runtime/` or the other experiments.

1. **Runs against the model.** Record random runs of the real core and ask for each step whether the model allows it.
2. **Tests from the model.** Let the model list its paths and replay each on the real leaders and vaults.

## Run it

Node 24. First `npm ci && npm run setup`. `setup.mjs` makes `build/`: commit `322d6dd`, the failover patch, and the hooks of `hooks.patch`.

| Command | What it does |
|---|---|
| `npm run parity -- rivals reads` | Is the TypeScript port the Blood model? Names are in `src/explore.ts`; without a name: all nine |
| `npm run parity -- reuse reuse2` | The port with ballot numbers that are used again |
| `npm run check -- 1 5` | 5 recorded runs from seed 1, checked. `--host` passes the error of a failed node on to its callers, as the Durable Object host does. `--ms` is the length |
| `npm run check -- 134 1 --host` | A run in which callers are told "did not run" about calls that ran |
| `npx tsx src/show.ts 4 40000 60` | The last 60 events of one run, with the model steps they became |
| `npx tsx src/paths.ts` | How many paths each small world has |
| `npm run replay -- small --sample 200` | Replay a fixed sample of the paths of one world |
| `npm test` | 150 paths of each world and three short recorded runs. This is what CI would run. `SAMPLE=20 npm test` is a quick look |
| `npm run mutants -- --list` | The mutant sample. Without `--list` it runs, up to 30 s of CPU per suite; the groups can run apart (`--generated --part 1/2`, `--hand`). Results go to `tmp/`; `node src/tally.mjs tmp/mutants.?.json` joins and counts them |
| `npx vitest run --project model --coverage` | Coverage of the model tests. `--project failover --coverage.reportOnFailure` for the tests that existed. `node src/coverage.mjs A B --missing` compares two reports |
| `blood/build.sh`, `blood/count.sh` | Count the Blood model's steps again. [`../blood-verify/README.md`](../blood-verify/README.md) says how to get the compiler. The first time: `. ./env.sh && "$BLOOD" pkg fetch` in `blood/` |

The 200 runs of the report, in parts of 20 seeds, two processes at a time:

```sh
npx esbuild src/runs.ts --bundle --platform=node --format=esm --outfile=tmp/runs.mjs
./run-parts.sh plain0 1 20            # plain1 21 20, ... plain4 81 20
./run-parts.sh host0 101 20 --host    # host1 121 20, ... host4 181 20
node src/sum.mjs plain > results/runs-plain.json
```

`node src/with-fix.mjs src/runs.ts tmp/fixed/runs.mjs` makes the same script with a core in which `Superseded` says `ran: "unknown"`; `src/replay.ts` works the same way.

## Files

| File | What it is |
|---|---|
| `src/model.ts` | The step-checker: a port of the Blood rules for elections, writes, answers and leases, without size limits |
| `src/explore.ts` | Visits every state of small worlds and compares the counts with Blood's |
| `src/check.ts` | Follows one recorded run with the model |
| `src/runs.ts` | Seeded runs with the faults of `../failover/src/stress.ts`, recorded and checked |
| `src/paths.ts` | One path for every (state, step) pair of a small world |
| `src/replay.ts` | Replays a path. Every message between a leader and a vault waits until the path delivers it |
| `src/mutants.mjs`, `src/judge.ts`, `src/tally.mjs` | Which judge notices which change of the core |
| `src/print.mjs`, `src/sum.mjs`, `src/coverage.mjs` | Add up and print results |
| `hooks.patch` | The recording hooks: one optional function in `Deps`, 43 added lines in six files. It is against the failover copy that `setup.mjs` makes, not against today's `runtime/`, which has no vaults. It is applied nowhere else |
| `blood/` | A counter around the unchanged Blood model |

| Result | What it is |
|---|---|
| `blood-counts.txt` | Steps that the Blood model allows, per world. Checked |
| `reuse.txt` | The two searches with reused ballots. Checked |
| `runs-plain.json`, `runs-host.json` | Seeds 1 to 100 as the simulator is, 101 to 200 with `--host`. Simulated |
| `runs-host-fixed.json` | Seeds 131 to 138 with `--host` and the one-word fix. Simulated |
| `replay.txt` | Paths replayed on the core. Simulated |
| `coverage.txt` | Branches reached. Measured |
| `mutant-sample.txt`, `mutants.json`, `mutants-long.json` | The sample, the first complaint of each judge (empty: none), and the harness alone for longer. Simulated |

## How the port is known to match

`blood/src/main.blood` explores the unchanged Blood model and counts, for each kind of step, in how many (state, step) pairs it is allowed. The port must give the same numbers. It does in eight complete worlds, for example 105,926 states and 539,177 edges in `writes3x2`. In the ninth, both find the planted defect after 9 steps. That compares counts, not each state. The port has no units, no end of a life and no "sent" mark.

## What an event becomes

- A leader is a slot. A restart, and each new try to be elected, is `Ask`.
- One commit of the leader's journal is one row. The checker finds the exclusive calls in it by their ids.
- A vault's change counts when it is on the vault's disk. If the vault crashes before, it never happened.
- The end of a lease is not recorded. The checker assumes it when a vault promises to somebody else. From then on no leader may count on that lease.
- After each write the vault's table is compared with the model's table by content.
