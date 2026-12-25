# Can the slow tails be closed without overspending?

Study of 2026-12-25 on runtime `0242e09`. Code, results and patch: [`experiments/tails/`](../experiments/tails/). Nothing was deployed.

All times are **simulated**: the real core on a virtual clock, with assumed latencies between regions. Dollars are **modelled** list prices per million attempts. "Held out" means traces and seeds that were not used for choosing.

## Answer

**Partly. The tail of the shipped settings closes on smooth traffic. The tail at the end of a budget falls to about the level of a central check, and cannot go lower. Bursts get much better, but leases still win there.**

| p99 of accepted calls, held out | Central | Durable leases | Shipped | Tuned | **Patch** | **Patch, tuned** |
|---|---|---|---|---|---|---|
| Budget runs out, smooth trace | 290 ms | 326 | 1177 | 1273 | **245** | **273** |
| Budget runs out, bursty trace | 272 | 300 | 1301 | 1281 | **319** | **268** |
| Budget runs out, code trace | 308 | 423 | 1235 | 1213 | **580** | **371** |
| Ample budget, smooth | 222 | 7 | 497 | 8 | **7** | **7** |
| Ample budget, bursty | 296 | 8 | 516 | 8 | **8** | **8** |
| Ample budget, code trace | 292 | 128 | 669 | 224 | **431** | **168** |

"Tuned" means longer loans, copies from 2 calls/s, and a leader that stays put. "Patch, tuned" keeps the last two; the patch brings longer loans itself.

No run overspent. That covers message loss, doubled messages and crashes.

**The burst result needs care.** The tuned runtime had no burst tail on the held-out bursts, so they test little. On the benchmark's own bursts p99 falls from 1,819 to 277 ms, but leases stay at 8 ms. Those bursts overlap with the tuning data.

**Recommendation:** apply [`runtime.patch`](../experiments/tails/patches/runtime.patch) after a review. For busy budgets also start copies at 2 calls/s and keep the leader still. Do not do that for cold budgets: at one call per minute it costs $51 against $5.52.

## Where the time went

I traced the slowest 1% in the three cases of the benchmark.

| Share of the waiting time | End of budget, tuned | Bursts, tuned | Shipped |
|---|---|---|---|
| The borrow waits until the leader has heard of refunds | 42% | 47% | 53% |
| The borrow travels | 42% | 44% | 46% |
| The leader collects units from other copies | 6% | 0% | 0% |
| The call is sent to the leader after all | 11% | 8% | 0% |
| Borrows waited for, per slow call | 3.0 | 3.0 | 1.1 |

So collecting scattered units was not the main cost. Three habits of the copy were:

1. **It reports refunds before it borrows.** That is up to two extra round trips.
2. **A call joins a borrow that has already left.** That borrow was sized without it. The call waits again, up to three times.
3. **It forgets demand in about half a second.** After a short silence it hands its share back, and the next burst finds nothing.

The benchmark's 856 and 1,109 ms reproduce exactly on its own commit `fb9ff36`. On `0242e09` they are 944 and 754 ms.

## The patch

1. A call that finds too few units goes to the leader at once. The refill runs beside it.
2. Refund totals travel with borrows and with calls that are sent on.
3. Shares are sized by the last 20 s of demand and by its busiest second.
4. **Last units:** when less than 0.3 s of demand is left, the leader calls all shares in and sells alone. It lends again at twice that level.
5. A copy repeats the leader's "none left" for 100 ms.
6. Loans cover 5 s and are renewed at 2 s.

Without step 1, p99 at the end of a smooth budget is 302 ms instead of 257, and 561 instead of 217 in bursts. Without step 4 it is 442 instead of 257 (tuning data). Step 4 is an old idea: recall everything to one primary.

**These did not help:** sending slow borrows twice, larger grants in bursts, refilling earlier, and barring speculative refills from starting a search. Better sizing alone did not help the tuned settings either.

## What got worse

- **More refusals that were not needed.** A copy may hold refunds that the leader has not heard of. With an ending budget 0.7–3.3% of attempts are refused wrongly at 50 calls/s, against 0.5–1.5% before. At 200 calls/s it is 3.5–3.9%, against 0.1–0.4%. Durable leases refuse 21–31% wrongly.
- **Much more so under faults.** With 1% of messages lost or with crashes it is 23–29%, against 4–18% before. The budget served stays within 0.3 points.
- **Slightly less may be sold.** On the held-out traces the budget served is within 0.2 points at 50 calls/s, and 1.3 points lower than tuned at 200 calls/s. On the benchmark's bursty ending it is 95.2% against 98.2% tuned. Central serves 95.5% there.
- **The last units are slow for everybody.** In the last 1% of the budget the median is 92–137 ms, like central. Leases accept in about 6 ms there, but refuse many.
- **A lost message can leave the caller unsure.** A call that was sent on and got lost ends as `unknown` after 10 s. These calls are errors and not in the p99. Errors still fall, from 3–5% to 0.4–1.5%.
- **Cost moves both ways.** Against shipped the patch costs 15% less to 8% more. It stays above leases ($2.05–2.35) and central ($1.62–2.29).
- **It changes the message protocol** (3 to 4). Old and new nodes cannot be mixed.

## What cannot be fixed

When reservations use up a budget, the free units are somewhere else, or a refund a moment ago made them. Somebody must ask. That is one round trip from Asia to the leader, about 200 ms. Central pays the same.

I tested two bounds that no real system reaches. If copies could lend to their nearest neighbour for free, p99 at the end falls only from 257 to 243 ms. If refunds could be spent where they were made without telling anybody, it falls to 245 ms, with 13% wrong refusals. In bursts with an ample budget lending would help more: 217 to 173 ms.

**The honest claim:** *a take is local while units are plentiful. When they run out it costs about what a central check costs, and it never overspends.* Do not claim fast takes to the last unit. Do not claim that bursts are as fast as with leases.

## Two defects in the present runtime

Both make `take` say "none left" too early. Neither oversells. The patch fixes both, and the fixes are worth taking even without the rest.

1. **In a crowd.** The leader asks copies for units. If another caller takes what comes in, it can answer "none" although copies still hold some. With 65 units and 90 buyers at once, only 59 to 64 were sold in 8 of 30 random runs. The contract allows this for units on their way to a copy, so some of these may be allowed.
2. **After a refund.** A borrow is on its way. Units are put back on the same copy, and gossip about them overtakes the borrow's answer. The copy then says "none left" for 100 ms. The contract promises that such units can be taken at once. A direct test fails on `0242e09`.

## Checks on the patched copy

Typecheck, 212 simulator tests, `SEEDS=100 npm run stress` and the examples pass. The stress harness has a new phase, a crowd for the last units. It kills 7 of the 8 new mutants; the eighth has a direct test. In the quick mutant run, `no-refence` survived; with more seeds it was killed, on a slightly earlier version. The [README](../experiments/tails/README.md#checks-of-the-patch) has the full list.

The first version failed 9 tests and sold 91 of 100 tickets. Four old tests had to change, because calls now take another path. One contract sentence is now stronger.

In all 950 simulated runs of the runtime and its variants, free units never fell below zero. That includes 168 runs with lost and doubled messages, 72 of them with crashes.

## Not known

- Real latency, real message loss and Cloudflare's queues. I only simulated.
- How the patch behaves when a deploy mixes versions. The protocol number refuses it; I did not test a rollout.
- Why the patch with default placement is slow on the code trace (431 and 580 ms). I did not trace it.
- At 2,000 calls/s the cold start keeps p99 near 420 ms. I did not work on that.
- The real workers and the demo were not run against the patch.
