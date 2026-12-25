# Tails: where the slow takes come from, and a patch

The [budget benchmark](../allowance-bench/) showed that a `take` is sometimes slow: near the end of a budget, in bursts, and with the shipped settings. This directory traces those calls, tries fixes, and holds a patch for the runtime. The findings are in [`plan/tails.md`](../../plan/tails.md).

Every time here is **simulated**: the real runtime core on a virtual clock, with assumed latencies between regions, 1 ms CPU per call and 2 ms per commit. Dollars are **modelled**: list prices times counts. Nothing was deployed.

## Run it

It needs Node 24 and git. Variants `D` and `D+` also need the ThrottleKit source in `../allowance-bench/third-party/throttlekit`.

```sh
npm ci
npm run setup                               # builds build/ from commit 0242e09 and the two patches
npm run typecheck
npm run bench -- report 'A,D,D+,E,E*,R,R*'  # keeps finished runs in results/; --fresh repeats them
npx tsx src/why.ts                          # traces the slow calls into results/why.json
npx tsx src/same.ts                         # same digest with --tsconfig tsconfig.base.json: all knobs off changes nothing
```

At most two processes run at once.

## What is what

| Path | What it is |
|---|---|
| `patches/runtime.patch` | **The recommended change**, with its tests, mutants and contract text. Applies to `0242e09` with `git apply` |
| `patches/experiment.patch` | Every idea as a knob that is off by default. Only for measuring |
| `src/trace.ts`, `src/why.ts` | Put each millisecond of a slow call into a phase |
| `src/variants.ts`, `src/cases.ts` | The policies and the workloads |
| `src/net.ts`, `src/worker.ts` | Lost and doubled messages, crashes; one run and its checks |
| `src/rest.ts`, `src/wrong.ts` | What is left of the tail; where the units are when a call is refused wrongly |
| `results/*.jsonl` | One line per run |
| `traces/azure-code.json` | A trace that no tuning has seen: requests and token counts from the Azure LLM inference dataset, code service (CC-BY). `prep-code.py` made it |

**Variants.** `A` one central leader. `D` ThrottleKit leases. `D+` the same leases, made durable, with a strict check at the end. `E` the runtime as shipped. `E*` the benchmark's tuned settings. `R` the patch with its defaults. `R*` the patch, with copies from 2 calls/s and a leader that stays put.

**Sets.** `tune` and `tune2` were used to choose: first halves of the traces, seeds 101–104. `report`, `report2` and `faults2` were run after the choice: second halves and the code trace, seeds 201–206. `original` repeats the benchmark's own cases, which overlap with the tuning halves. After the first run I fixed two more cases of an early "none left" in the patch and ran `R` and `R*` again. No setting changed, and no p99 changed.

## Columns

`p99` is over the accepted calls of all seeds together; `worst` is the worst seed. `last 1%` is the end of the budget. `used` is the share of the budget that was served. `refused wrongly` counts attempts refused although the budget could cover them. `least` is the fewest units that were free at any moment: below zero would be an overspend. `books` is the runtime's own audit after the faults. `over`, `errors` and `used` are percentages. `rows` and `$/M` are per attempt and per million attempts.

## Every idea, on the tuning half (simulated, p99 in ms, dollars per million modelled)

| Change to `E*` | Rich, bursty | Poor, smooth | Poor, bursty | $/M, poor smooth |
|---|---|---|---|---|
| none | 1248 | 1026 | 1348 | 3.47 |
| refunds travel with the borrow (`puts`) | 410 | 710 | 920 | 3.37 |
| go to the leader at once (`ask`) | 248 | 442 | 454 | 4.29 |
| send slow borrows twice (`hedge`) | 1235 | 1102 | 1425 | 3.47 |
| larger grants in bursts (`boost`) | 1241 | 964 | 1397 | 3.45 |
| size shares by 20 s of demand (`memory`) | 1252 | 1128 | 1470 | 3.33 |
| the same, and by the busiest second (`peak`) | 1201 | 1128 | 1470 | 3.33 |
| refill earlier (`early`) | 1274 | 1150 | 1411 | 3.65 |
| speculative refills never search (`spare`) | 1211 | 1029 | 1346 | 3.45 |
| **all that helped (`full`)** | **217** | **257** | **281** | **3.13** |
| `full` without `ask` | 561 | 302 | 489 | 3.00 |
| `full` without last-units mode | 216 | 442 | 461 | 3.84 |
| `full` without the memory | 208 | 254 | 278 | 3.16 |
| bound: copies lend to each other for free | 173 | 243 | 281 | 3.10 |
| bound: refunds stay in their region (not sound) | 181 | 245 | 270 | 3.11 |
| `A`, central | 274 | 281 | 278 | 1.66 |

The memory matters with the shipped lengths of a loan: there p99 on the rich smooth trace is 269 ms without it and 7 ms with it. The two bounds were not built. They give copies knowledge or units that a real one would have to fetch.

## Checks of the patch

On a copy of `runtime/` outside the checkout, with at most two processes.

| Check | Result |
|---|---|
| `typecheck` | passes |
| `npm run test:sim` | 212 of 212 |
| the same with `SEEDS=150` | 211 of 211; one test came later |
| `SEEDS=100 npm run stress` | passes; seeds 201–1000 as well |
| examples, `SEEDS=40` | 9 of 9 |
| 8 new mutants | 7 killed by the stress harness; 1 needs a rarer schedule and has a direct test |
| all 165 mutants, before the last small fix | 154 killed, 10 known survivors, 1 new one, now explained |
| quick mutants, final patch | 33 of 34 killed. `no-refence` survives 60 seeds; 200 seeds killed it on a slightly earlier version |
