# See more: a harness that hears what callers hear, and three other schedulers

One experiment on `runtime/test/stress`. The report is [`plan/see-more.md`](../../plan/see-more.md). Everything here ran in the simulator, except one test in local workerd. `runtime/` itself is unchanged.

| File | What it is |
|---|---|
| `see-more.patch` | All changes to `runtime/`: the simulator, the harness, the schedulers. Made against `5a8b2b5`; apply with `git apply` from the repository root |
| `setup.sh` | Makes a patched copy in `work/` (ignored by git) |
| `repro/no.mts` | The shortest schedules for the findings |
| `measure.mjs`, `results.json`, `results.md` | The scheduler comparison, one process at a time; its results, raw and as tables. (Run from the patch before the default became `mixed`; the runs are the same) |
| `blind.mjs` | Eight edits that make the runtime worse in ways that no check looks at |

## Reproduce

From this directory, with Node 24:

```sh
./setup.sh

# the findings, each in a few messages
work/runtime/node_modules/.bin/esbuild repro/no.mts --bundle --platform=node --format=esm --outfile=work/no.mjs
node work/no.mjs

# the harness
cd work/runtime
npm run typecheck
SEEDS=60 KEEP_GOING=1 npm run stress                  # passes
SCHED=pct SEEDS=20 npm run stress                     # or aimed, fork
SCHED=random STRICT=code FROM=20 SEEDS=1 npm run stress            # also 24, 27
SCHED=random STRICT=join FROM=104 SEEDS=1 npm run stress           # also 120, 160
SCHED=random STRICT=gone SEEDS=40 KEEP_GOING=1 npm run stress
SCHED=random STRICT=twice SEEDS=40 KEEP_GOING=1 npm run stress
npx vitest run --project workers -t "whoever waits"   # real workerd: the text of an abort reaches the callers
cd ../..

# the schedulers (hours on a busy laptop; what is in results.json is not run again)
node measure.mjs run none 60 1
node measure.mjs run sample 30 1
node measure.mjs run known 40 1
node measure.mjs run blind 15 1 random
node measure.mjs run sample 30 1001 random,aimed      # the repetition with other seeds
node measure.mjs table
```

A failure of a run that is not `random` names its run: put the text after `REPLAY=` into that variable and start `test/stress/cli.ts` as `measure.mjs` does (bundled by esbuild).

## What the patch changes

- **`sim.ts`.** Callers of a node that dies get the text that the host was given, as with `ctx.abort(text)`. Every error that crosses between nodes keeps its text and loses its properties, as with real RPC. The host can refuse a message as `overloaded` before the node sees it. Failed writes can carry any text. New hooks: around every handled message, after a write has landed, on errors that the host swallows, and for the length of each delay.
- **`harness.ts`.** `ran: "no"` is checked in three places (below). Callers who are told "no" often give up. `sequence` is used. Failed writes have their own rate: before, a run hardly ever met one. Programming errors inside a node (`TypeError` and the like) are failures, also if its peers cope.
- **`schedule.ts`.** `random`, `pct`, `aimed`, `fork`, and `mixed` (the default): `random` and `aimed` in turn, on the same seeds.

| Check of `ran: "no"` | Against |
|---|---|
| What the router tells the caller | Every run in the final state with a lower number |
| What a leader says that has looked the key up (`sure`) | The same, at the moment the message came in, also if the answer is lost |
| What a caller hears who then gives up | Every later run |

`STRICT` switches on the checks that fail on the runtime as it is. Remove a name from `strict` in `harness.ts` when its defect is fixed.
