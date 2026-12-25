# Does an elastic budget beat the simple ways?

Run on 25 December 2026. Code, raw results and charts are in [`experiments/allowance-bench/`](../experiments/allowance-bench/). Unless a number says otherwise it is **simulated**: the real algorithms on the runtime's virtual clock, with injected latency and modelled CPU and disk. Dollars are **modelled** from list prices. Nothing was deployed.

## Verdict

**For metering LLM calls, no. Use one central object, and start the model call while the check is running.** That design (A+ below) added 0 ms at the median, did not overspend when holds were upper bounds with room to spare (0.14% when they were exact, from aborted calls), served as much of the budget as anything else that is safe, and cost 40 to 50% less than the elastic object. An elastic quantity does do what it claims. It never overspent in 386 runs with holds that were true bounds, answered in 5.5 ms at the median in every busy region, and served as much of the budget as a central check even when demand moved, where leases served up to 18 points less (with 10 s of demand or more in the budget) and an outdated fixed split up to 38 points less. But an ordinary lease library is as fast while money is plentiful and costs less, and when money is short the elastic object's slowest 1% of requests take about a second, four times as long as asking the center. What is left is a narrow case: the answer must be durable, must come before any work starts, must be local at the median, the traffic moves between regions, and the budget is worth less than about a minute or two of demand. We have not met anybody who has that case. Without an operator's trace that shows it, this experiment does not justify the primitive's complexity for budgets.

## Where the lines are

Five regions with equal traffic, unless stated. E* is the elastic object with settings that I tuned; E is as shipped.

| Against | E* wins when | E* loses when |
|---|---|---|
| **A** central check, median latency | at least 1 request/s for the budget (E: about 20/s) and callers in more than one region | one region, or colder than that: same latency, more cost |
| **A**, p99 latency | money is plentiful and the budget gets about 20 requests/s or more (164 against 368 ms in five regions; 7 ms from 100/s) | the budget is running out: 0.7 to 1.3 s against 0.2 to 0.3 s |
| **A**, throughput | more than about 500 requests/s on one budget, where A's one object is full (this follows from the assumed 1 ms per operation) | below that |
| **A**, cost | never while A keeps up: 1.3× at 100/s, 2× at 20/s, 9× at 1/s, 22× at 0.1/s | |
| **A+** central check beside the call | the call cannot be aborted, or must not start before a yes | otherwise |
| **C** fixed split | more than about 2% of traffic moves after the split was made, and the budget is within 5% of demand | the split is right, or there is money to spare: C is as fast, cheaper, and rides out a partition |
| **D+** leases, best correct version | demand moves (+6 points of the budget served), or small budgets at low rates (+12 to +18 points at 5 requests/s and 10 to 30 s of demand) | everything else: same median, equal or better p99, and cheaper: 1.1× at 500/s, 1.9× at 20/s, 7× at 1/s |

At 50 requests/s and more, D+ serves within 1.6 points of E* once the budget is worth 10 s of demand. For the smallest budgets the served share varies a lot between seeds.

## Method

**One harness.** Every system runs on the runtime's own clock, latency table (`runtime/src/core/regions.ts`), jitter rule and virtual CPU. Each object spends 1 ms of CPU per message and 2 ms per commit, and callers that arrive during a commit share the next one. So only the algorithm differs. All systems get the same requests for the same seed.

| | System | What it is |
|---|---|---|
| A | central check | one object in the busiest region; reserve, then settle |
| A+ | speculative | A, but the call starts at once. A refusal aborts it, and its input tokens are charged. After a refusal the region checks first |
| L | central ledger | after TigerBeetle, Tollgate and Convex: a record per hold, stable ids, posted once, two rows per operation. Not those products |
| B | check, then record | a regional cached total, refreshed every 5 s and by each recording; the real cost is added after the call |
| C, C= | fixed split | C knows each region's true share in advance, which nobody does. C= is a fifth each |
| D | [ThrottleKit](https://github.com/AmeyaBorkar/throttlekit) `twoTier`, leased | **the library itself**, unpatched, commit `867678d`. Leases of 5 s of demand, next one fetched at 2 s |
| D-durable, D+ | | D with a disk write in the region, like E. D+ also asks ThrottleKit's strict limiter when a whole lease is refused |
| D-federate | ThrottleKit `federate` | as shipped |
| E, E* | elastic quantity | this runtime, unmodified. E: defaults. E*: shares of 5 s, refill at 2 s, copies from 2 operations/s, leader stays |
| F | local counters | Kong and Envoy style: admit against the last known total plus own holds, sync every second |
| P* | product | the object of `products/allowance` at `d6e7b8d`, with holds, receipts and idempotent settling, on E*'s settings |

D and E* differ only in what moves the money, so D-durable and D+ against E* is the test of the claim in [competitors.md](competitors.md): durable regional admission with redistribution.

**Requests** come from two public traces, both CC-BY 4.0. Each region replays its own stretch, with the trace's token counts and pattern of gaps, stretched to the wanted rate.

- [Azure LLM inference trace 2023](https://github.com/Azure/AzurePublicDataset), conversation: 19,366 requests in an hour. Median 1,020 tokens in and 129 out.
- [BurstGPT](https://github.com/HPMLL/BurstGPT): the 20,000-request stretch whose rate varies most, 93 requests a minute on average and 719 at the peak.

Neither says which customer or region a request came from. Those are my assumptions: us-east 35%, eu 30%, us-west and asia 15%, sa 5%, as in the earlier experiments. I also assumed $3 and $15 per million tokens, 500 ms to the first token and 20 ms per token.

**Holds.** By default a request holds its input plus 1,000 output tokens, the longest answer in the trace, and settles when the call ends. That is a true bound, about three times the usual cost.

**The judge** keeps its own ledger outside the systems. A refusal counts as false only if a central ledger could have covered it at every moment between request and answer. Tests check that it catches a system that lies, finds the overspend of B, and finds nothing against A.

**Repeats.** Medians of 5 seeds for the first table and 3 elsewhere, 1 for the throughput ceiling.

## Results

### Money to spare, 50 requests/s, five regions

| | p50 ms | p99 ms | p99, bursty trace | refused wrongly | rows per request | $ per million |
|---|---|---|---|---|---|---|
| A | 101 | 296 | 220 | 0 | 2.0 | 2.29 |
| A+ | 0 | 0 | 0 | 0 | 2.0 | 2.29 |
| L | 101 | 300 | 220 | 0 | 4.0 | 4.31 |
| B | 3.5 | 4 | 4 | 0 | 1.0 | 1.31 |
| C | 5.5 | 7 | 8 | 0 | 2.0 | 2.31 |
| C= | 5.5 | 7 | 8 | **13.7%** | 1.7 | 2.01 |
| D | 3.5 | 4 | 5 | 0 | 0.02 | **0.33** |
| D+ | 5.5 | 7 | 8 | 0 | 2.0 | 2.33 |
| E | 5.6 | **489** | 503 | 0 | 4.1 | 4.72 |
| E* | 5.5 | 7 | **1,109** | 0 | 3.1 | 3.80 |
| F | 3.5 | 4 | 5 | 0 | 0.1 | 0.41 |
| P* | 5.5 | 8 | 190 | 0 | 2.8 | 3.47 |

- By region, A takes 6 ms at home and 102 to 264 ms elsewhere at the median. E* takes 6 ms everywhere.
- 100 ms is about 3% of a median call, which lasts 3 s under the assumptions above.
- **The bursty trace hurts E\* and not D.** D's lease has a fixed size, set from the mean rate, which I told it. E* learns its share from recent demand, so a burst after a quiet spell finds a small share. The p99 of single seeds ranged from 133 to 1,979 ms.
- **The product's object costs no more latency** than the bare quantity.

### Money for 70% of the demand

| | overspend | budget served | p50 / p99 ms | refusals that were false | $ per million |
|---|---|---|---|---|---|
| A | 0 | 97.8% | 94 / 217 | 0% | 1.65 |
| A+ | 0 | 99.0% | 0 / 190 | 0% | 1.67 |
| B | **13.6%** | 100% | 3.5 / 4 | 0% | 1.07 |
| C | 0 | 97.7% | 5.5 / 7 | 99% | 1.66 |
| C= | 0 | 85.1% | 5.5 / 7 | 100% | 1.49 |
| D | 0 | 97.2% | 3.5 / 168 | 100% | 0.53 |
| D+ | 0 | 97.4% | 5.5 / 292 | 97% | 2.33 |
| D-federate | **38.4%** | 100% | 3.5 / 116 | 0% | 0.34 |
| E | 0 | 98.1% | 5.7 / 1,151 | 1% | 4.23 |
| E* | 0 | 98.0% | 5.6 / 856 | 4% | 3.26 |
| F | 0 | 99.1% | 3.5 / 5 | 30% | 0.36 |

![Exhaustion](../experiments/allowance-bench/charts/1-exhaustion.png)

- **"Refused although money was left" sounds worse than it is.** Near the end, hundreds of refusals point at the same few cents in another region, which are spent soon after. Read "budget served" for the money. By that measure the correct designs, apart from the equal split, are within two points of each other.
- What E* buys here is an honest "no": its refusals are nearly always right. That matters if a refusal stops a customer's job, and not if the caller tries again.
- The slow tail is confined to scarcity. In the last 1% of the budget E* takes 105 ms at the median and 1,008 ms at p99, and A takes 79 and 224. The leader asks every holder for half of its units, then for the rest; I read that in the code and did not measure how the second divides.

### Other situations

| Situation | A | A+ | C= | D+ | E* | F |
|---|---|---|---|---|---|---|
| **Busy region moves every 40 s**, money for 90%: budget served | 99.3% | – | 85.5% | 93.3% | **99.4%** | 99.6% |
| same: p99 ms | 300 | – | 7 | 257 | 1,217 | 4 |
| **Herd**: 10× load at the end, three retries: budget served | 96.6% | 98.9% | 92.5% | 96.2% | 97.0% | 99.3% |
| same: p99 ms | 218 | 213 | 8 | 360 | 1,071 | 5 |
| **Low estimates** (average answer instead of longest): overspend | 3.0% | 3.3% | – | 3.4% | 3.6% | 5.9% |
| **Region cut off from the center for 30 s**: its requests served | 0% | – | – | 33–46% | 16–24% | 100% |
| same: first refusal after | 1 s | – | – | 4–10 s | 7–8 s | never |
| same: last failure after healing | 1.0 s | – | – | 0.2–0.9 s | 0–0.3 s | – |

- **B overspends 61% in the herd**, and D-federate 93%.
- **With low estimates everybody overspends** by 3 to 6% (B: 14%). No placement of the counter fixes a hold that is too small.
- **In a partition** a perfect fixed split serves 100%, because it never needs the center. E* lives on its share for about 8 s. Shipped E refused after 3 to 5 s, and in the 30 s after healing it still had requests slower than 500 ms.
- **F did not overspend with true bounds** only because the holds are so much larger than the costs. With exact holds it overspent 2%.

### Small budgets, and splits that are out of date

![Budget size](../experiments/allowance-bench/charts/2-budget-size.png)

![Forecast](../experiments/allowance-bench/charts/4-forecast.png)

With a budget 5% above demand, a split made from old shares serves 95.4% if nothing moved, 91.3% if 5% of traffic moved, and 59.1% if 40% did. E* stays between 96 and 98%, D+ between 95 and 96%.

### Rate and regions

![Rate](../experiments/allowance-bench/charts/3-rate.png)

With one region everything answers in 5.5 ms and E* only costs more. The exception is above about 500 requests/s: E* adds copies inside the region and still answers in 10 ms at 2,000/s, where the other designs, as written here, have one object per region and shed load. Running several of those objects per region would fix that for them too; I did not build it.

### Cold budgets: simple wins

200 budgets, one request a minute each, 1% of requests from another region. This stands for Cloudflare's estimate that about 99% of its rate-limit keys are seen in one data center ([bolder-paths.md](../research/bolder-paths.md)).

| | p50 / p99 ms | messages | rows | $ per million |
|---|---|---|---|---|
| A | 5.5 / 97 | 2.0 | 2.0 | **2.31** |
| D | 3.8 / 99 | 2.6 | 0.6 | 0.96 |
| E, home near its users | 5.5 / 153 | 2.7 | 2.0 | 5.53 |
| E as shipped, all homes in us-east | **92.6** / 364 | 2.7 | 2.0 | 5.53 |
| E* | 7.8 / 151 | 18.6 | 21.3 | **54.28** |

- An idle budget costs nothing in either design: after the last request there are no messages, rows or timers. Creating one takes E 4 rows and 4 messages against 1 row.
- E's extra cost is time awake: about a second after each lone request, against 6 ms.
- **E\*'s settings are wrong for cold budgets.** Its low threshold starts copies for single requests. There is no setting here that is good for both.
- `home` is one setting per definition. If most budgets are in Europe and `home` is us-east, each request crosses the ocean. A plain object starts near its first user.

### Local workerd (measured)

1,285 requests at 30/s on one busy laptop, real Durable Objects and SQLite, injected latency. No refusals, failures or overspend in any of the three.

| | p50 ms | empty request, p50 | p50 without it | simulated p50 |
|---|---|---|---|---|
| A | 107 | 16 | 91 | 88 |
| D-durable | 42 | 23 | 20 | 5.5 |
| E* | 16 | 7 | 10 | 5.5 |

The order agrees with the simulator. The tails (439, 890 and 190 ms) are mostly the laptop: an empty request took up to 504 ms at p99. This is no evidence about deployed latency, and the difference between D and E* is within the noise of the machine.

## ThrottleKit: what I ran and what I found

- **`federate()` overspends when requests overlap.** With a limit of 100 it admitted 1,000 of 1,000 concurrent requests. Every request that waits for a lease adds the whole lease to the balance. I reproduced this with only their code, and also ten admissions against a budget of one, and one unit spent twice after a regional refill was stored but its answer was lost. All three are in `tests/throttlekit.test.ts`. A comment in their own test file mentions "the separate coalescing double-credit". Nobody has been contacted.
- **`twoTier` passed** the same concurrent test and never overspent in the bench.
- **It has no refund.** Without one, holds that are true bounds use up the budget: 35% of it served. All D rows except "D-norefund" include a small purse for refunds that I wrote beside the library.
- **D's credits are in memory.** A crash strands up to a lease and the purse. That is the price of its low cost. D-durable and D+ pay the same disk write as E, but I did not write their recovery code.

## What this suggests for the runtime

1. **The defaults are wrong for real distances.** `lowWaterMs: 300` starts a refill when 0.3 s of demand is left, but the trip can take 260 ms, and `leaderMinOpsPerSec: 2` lets borrows drag the leader around: 9 to 11 moves in a 60 s run. Changing both, and `horizonMs`, took p99 from 489 to 7 ms.
2. **Refunds take the long way.** A `put` goes to the leader and must be borrowed back. With holds three times the cost, most units make that trip. D keeps them in the region.
3. **Scarcity needs another mode.** Below a few seconds of supply, sending requests to the leader would give A's 0.2 s instead of E's second.
4. **`home` should be a property of the object**, not of the definition.

## Reasons to doubt this

- **The simulator is this project's own.** Commit time (2 ms) and CPU (1 ms per message) are assumptions. The ceiling of 500 requests/s follows from the second. With slower commits, D (which writes nothing in the region) would gain on E.
- **I wrote A, L, B, C and F**, and tuned D and E* myself, on the same Azure workload that the first tables use. The bursty trace was not used for tuning, and there E* does badly. C and D are told the true rates and shares; E* is not.
- **Regions, customers and budgets are invented.** The traces do not contain them, and stretching a trace changes its bursts. On the bursty trace the real rate was 106 to 214 requests/s, not 50.
- **Runs last one or two minutes**, with three to five seeds. Treat differences in p99 of less than 2× as noise.
- **One router per region.** Real gateways have many, each of which must learn where the copies are.
- **A+ depends on the provider.** I charge the input of an aborted call and no output. If a provider bills more after an abort, A+ overspends by that. It does not fit tools with side effects.
- **Not tested here:** crashes, repeated requests with the same id, hold expiry, refills, and the monthly free allowance. E, E* and the baselines trust the caller to settle; L and P* keep records.
- **Runtime version.** The runs used the working tree of 25 December, 05:34 to 06:28. I ran the exhaustion, moving-region and recovery experiments again on commit `fb9ff36`, and the result files were identical byte for byte.

## What an operator's trace would add

One de-identified file with, for each request: time, region, budget, hold, final cost and outcome. It would answer what this bench had to assume.

1. How many budgets are busy in two or more regions **within the same minute**? If hardly any, stop.
2. How often is a budget down to less than a minute or two of demand? Above that, a fixed split or a lease serves the same money.
3. How quickly do regional shares move?
4. Can calls be aborted, and what does that cost? If they can, A+ settles the matter.
5. What does a false refusal cost, compared with 100 ms or with 1% overspend?

I would go on with elastic budgets only if the trace shows moving demand on scarce shared budgets **and** the operator cannot start work before the answer.

## Run it again

```sh
cd experiments/allowance-bench
npm ci && npm run fetch           # ThrottleKit at the pinned commit, and the traces, into third-party/ (ignored by git)
npm test                          # is the judge fair, and ThrottleKit's two schedules
npm run bench -- all              # about 25 minutes; `SEEDS=5 npm run bench -- hot` for the first table
npx tsx worker/measure.ts         # local workerd; needs `npm ci` in runtime/
npm run charts                    # needs experiments/simulation/.venv
```

The requests that the bench replays are in `traces/`, so only ThrottleKit has to be fetched. Prices are from [Cloudflare's page](https://developers.cloudflare.com/durable-objects/platform/pricing/), read on 25 December 2026, without the free allowance: $0.15 per million requests, $1 per million rows written, $12.50 per million GB-s.
