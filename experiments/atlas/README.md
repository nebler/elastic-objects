# Atlas: which workloads fit an elastic object?

Nine small objects, each against one central object and against the simplest standard design for its workload. The findings are in [`plan/atlas.md`](../../plan/atlas.md). Every number is in [`results/TABLE.md`](results/TABLE.md).

Latencies, answers and rules are **simulated**: the unmodified runtime on its own virtual clock, and hand-written rivals on the same clock. Dollars are **modelled** from list prices. Only `npm run cpu` is **measured**, on one busy laptop. Nothing was deployed.

## Run it

```sh
npm ci
npm test                            # the checker, the harness, and nine systems that lie to the judges
npm run classify                    # the repository's `explore` over every object; SEEDS=n
npm run cpu                         # real CPU of reads that look at every key
npm run bench                       # everything, 3 seeds: about 45 minutes of CPU, half of it the leaderboard at 3,000/s
npm run bench -- auction,promo      # some workloads; RATES=300 SEEDS=1 SYSTEMS=tuned,rival DRY=1 make it smaller
npm run table                       # results/*.json -> results/TABLE.md, with the verdicts
DEMAND=stays npm run bench -- auction && npm run table -- stays   # demand that does not move; or DEMAND=even
npx tsx src/tune.ts rate,ad         # the settings sweep for quantities
TAKE=20 npx tsx src/repro-scarcity.ts   # what a scarce quantity costs, without the rest
```

## What is compared

| name in the results | what it is |
|---|---|
| `tuned` | the elastic object, with settings chosen per object (`tuned` in `src/workloads.ts`) |
| `shipped` | the elastic object with the runtime's defaults. Left out from 300/s on where `tuned` changes only the spawn threshold, because the runs are then the same |
| `central` | one object in us-east with hand-written logic. 1 ms of CPU per call, so **1,000 calls a second**. Refuses a call when more than 1 s of work is queued |
| `fast` | the same with 0.05 ms per call, so 20,000 a second: about what one Redis or a good database would give. Not part of the verdict |
| `rival` | the standard design, below |

| workload | mix of calls | rule that the judge checks | standard design |
|---|---|---|---|
| reactions | 50% react, 50% read | every acknowledged vote is in the tally | objects per region, rolled up every 0.5 s |
| auction | 10% bid, 90% view | bids rise, the best one wins, none after the soft close | one writer, a read cache of 0.5 s per region |
| leaderboard | 50% submit, 50% top 10 of 1,000 players | no acknowledged best score is lost | objects per region, rolled up |
| rate limit | take, against 80% of demand | at most 5% over a full bucket plus the refill, in any 1 s or 5 s | a bucket per region, shares set each second by demand |
| ad pacing | 95% spend, 5% status; money for 70% | spending never runs ahead of the schedule | a budget per region, shares set each second by demand |
| game economy | 40% mint, 40% look, 20% trade; cap at 70% of mints | no item twice, cap holds, each item is with its last buyer | stock and items split over regions; if yours is empty, ask the next |
| presence | 88% heartbeat, 10% count, 2% leave | the count is within 10%, 95% of the time | a member list per region in memory, counts rolled up |
| promo code | 70% claim, 30% look; one try in ten is a repeat | at most the cap, at most one per user | one writer with a read cache; at 3,000/s, objects by hash of the user, each with part of the stock |
| credits wallet | 90% debit, 10% balance; empty twice | never overspent, invoice matches | one balance; far from empty, a region accepts alone and reports every 0.5 s |

**Left out: feature-exposure counters.** They are the reactions object with fewer readers. A competent engineer adds them up in the server's memory and writes batches to an analytics store, which costs no object at all. The promo code took its place, because "capped, and one per user" is common and mixes a rule that fits with one that does not.

## Classes of the methods

| object | read | merge | exclusive |
|---|---|---|---|
| Reactions | totals | react | close |
| Auction | view | – | bid |
| Leaderboard | top | submit | – |
| Bucket | – | take | refill (`sees: "acknowledged"`) |
| Pacing | status | spend | release |
| Economy | item | mint | trade |
| Presence | online | beat, leave | – |
| Promo | left | – | claim |
| Wallet | balance | debit | topUp |

`npm run classify` finds no counterexample for these on seeds 1 to 3, which proves nothing. It does find both planted mistakes (`PromoWrong`, `ReactionsWrong`) on each seed. `BucketPeek`, a refill that uses `peek()`, turned out to be safe: it only ever puts too few.

## Load

Three regions: us-east, eu and asia (80, 150 and 210 ms apart). 10, 300 and 3,000 calls a second for 120, 60 and 30 s, at random moments. us-east sends 70%, eu 20%, asia 10%. Over ten seconds in the middle, us-east and asia swap. Every central object is in us-east, where demand starts. Latency and the share of answers count after the first 5 s; rules count from the start.

A message costs half the round trip plus up to half of that again. A commit takes 2 ms, and calls that arrive meanwhile share the next one. Both are the simulator's assumptions. Messages are never lost here and nothing crashes. Cron calls and top-ups are repeated every 0.5 s if they are refused.

The standard designs are told what someone would have to configure: how many objects a region needs at its peak (4 at 3,000/s). The elastic object finds this out by itself.

**Extra CPU for two reads.** The simulator charges 1 ms for every read. The top 10 and the count of members look at every key, and that costs more in reality, so I charge 2 ms for the leaderboard, and 1, 2 and 25 ms for presence at the three loads. Measured with `npm run cpu`, median of about 0.7 s of repeats:

| keys | top 10, elastic | top 10, a `Map` | count, elastic | count, a `Map` |
|---|---|---|---|---|
| 1,000 | 2.0 ms | 0.03 ms | 1.5 ms | 0.005 ms |
| 10,000 | 20 ms | 0.6 ms | 15 ms | 0.04 ms |
| 30,000 | 63 ms | 2.2 ms | 62 ms | 0.2 ms |

## The verdict

Written down in `src/table.ts` before the full run. Two rivals and the repeat of cron calls were changed after it; `plan/atlas.md` says how.

- A system qualifies if its rule held on every seed and it answered 99% of the calls.
- Two that qualify are compared on p50 and p99 of every method, on the share of units handed out, and on cost. A latency differs if it is 1.5 times and 20 ms apart, a share if 2 points, a cost if 1.5 times and $1 per million calls.
- **Win**: better in something, worse in nothing. **Lose**: the reverse. **Tie**: a trade, or no difference. With a tie, build the simpler one.
- A cell shows the worse of the two results, against `central` and against `rival`. The elastic object gets the better of its two settings.

## Prices

Cloudflare's list prices for Durable Objects without the free allowance, as read for [`plan/benchmark.md`](../../plan/benchmark.md): $0.15 per million requests, $1 per million rows written, $12.50 per million GB-s. An object with a timer cannot sleep and is billed for the whole run. `fast` is priced as if it were a Durable Object, which it is not, so ignore its dollars.

## Friction log

**No broken promise and no failing seed.** One performance fault matters:

- **A scarce quantity falls back to one object.** When units are short, waiting calls are forwarded to the leader, which asks every holder. Bare reproduction: 2,500 calls/s for 1 to 39 units each, supply for 70% of them. Up to 21% of the calls are forwarded, and p99 is 1,041 to 1,579 ms (seeds 2 and 1), against 27 to 36 ms when there is plenty. The code is the `d.short` branch of `serveMerge` in `runtime/src/core/copy.ts`. Run `TAKE=20 npx tsx src/repro-scarcity.ts`. In ad pacing at 3,000/s the leader became so busy that it also refused a call that would have added money (seed 3, first run; since then the harness repeats such calls). No setting that I tried brought p99 at 300/s under 680 ms for the rate limit or 900 ms for pacing (one seed).

**Could not be expressed**
- A sorted field for a top N, and a count over `each`. Both mean looking at every key, about 2 µs each (**measured** on a laptop). The simulator charges a flat 1 ms per read and hides this. I charged the measured cost.
- Forgetting a key of `each`. Presence therefore leaks memory by design.
- "Refill up to a lid", or anything by the clock. It needs a cron caller and a method that asks every copy.

**Awkward**
- `close` cannot return the final tally of a poll, because votes still arrive after it.
- A new item can be unknown at the leader: 2 to 5% of trades of recent items were refused as "unknown item". `sees: "acknowledged"` would fix that, at a round trip to the farthest copy for every trade.
- Presence needed a trick (time and "left" in one number) to halve the cost of a read.
- The best settings differ per object, and those for a budget made the rate limit worse.

**What the types let through**
- "One per user" as a merge with a `peekHas`, and a `close` that stores the tally it can see. `explore` found both, on every seed.
- A refill that uses `peek()` compiles too. I expected it to overfill, and I was wrong: it can only put too few.

## Files

`objects/index.ts` the elastic objects, with the reason for each method's class · `src/workloads.ts` callers, rules in plain code, judges · `src/rivals.ts` the rivals · `src/elastic.ts` the runtime with a meter for the bill · `src/drive.ts` one run · `src/run.ts`, `src/table.ts` all runs, verdicts · `src/repro-scarcity.ts` a small reproduction · `results/*.json` one file per workload, `results/stays`, `results/even` the runs with other demand · `results/tune.txt` the settings sweep · `results/repro-scarcity.txt` the reproduction
