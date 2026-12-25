# Do the atlas's wins need merge and escrow?

Run on 25 December 2026. Code, commands and every number: [`experiments/atlas-controls/`](../experiments/atlas-controls/). Latencies are **simulated**, dollars are **modelled**, nothing was deployed. Workloads, demand, judges and the verdict rule are the [atlas's](atlas.md), unchanged.

## Answer

**Mostly no. Of the 3 wins, 2 disappear.** The auction and the promo code at 300/s are ties against one ordinary object whose writer moves and which has read copies. That object is as fast and costs 26 to 32% less.

**One win survives, narrowly: the item drop at 3,000/s.** It survives because one object takes 1,000 calls/s, and the drop has 1,800 writes/s. Give both sides a machine that takes 20,000 calls/s and it is a tie.

**With this one extra rival, the atlas's 3 wins, 11 ties and 13 losses become 1 win, 10 ties and 16 losses.**

Merge does one thing that the controls cannot: **it accepts writes in several regions at once.** For votes and heartbeats at 300/s, the mean write takes 6 ms instead of 70. But an object per region with a roll-up, which the atlas calls the standard design, does the same there.

## The controls

- **mover**: one plain object. Its home moves to where its callers are. The move copies the runtime's own handoff: copy the state while serving, pause, send the rest, commit, forward. The pause is 160 to 230 ms between us-east and asia. The rule was tuned on other seeds and fixed before the bench.
- **replicas**: one plain writer in us-east and read copies in each region. A write reaches them about 0.2 s later. After 2 s of silence a copy asks the writer.
- **both**: a moving writer with read copies. This is what a competent team would build.

They kept every rule in all 333 runs. Controls that lie are caught: two homes at once (8 of 9 judges; the rate limit's cannot see it), a move that forgets writes (all 5 judges tried), a stream that stops.

## The atlas's wins and ties, checked again

The verdict is for the elastic object. "Item drop" is the workload that the atlas calls game economy. Medians of 3 seeds; demand moves from us-east to asia.

| workload | load | atlas | mover | replicas | both | result | why, against `both` |
|---|---|---|---|---|---|---|---|
| auction | 300/s | **win** | win | win | tie | **tie** | bid 5.7 / 301 against 5.6 / 304 ms (p50 / p99) |
| promo code | 300/s | **win** | win | win | tie | **tie** | claim 6.5 / 313 against 5.8 / 306 ms |
| item drop | 3,000/s | **win** | win | win | win | **win** | `both` refuses 27% of calls |
| reactions | 300/s | tie | win | win | win | tie | vote p99 7.7 against 305 ms |
| reactions | 3,000/s | tie | win | win | win | tie | `both` refuses 17% |
| leaderboard | 300/s | tie | win | win | win | tie | submit p99 8 against 304 ms |
| leaderboard | 3,000/s | tie | win | win | win | tie | `both` refuses 17% |
| presence | 300/s | tie | win | win | win | tie | heartbeat p99 8 against 304 ms |
| auction | 3,000/s | tie | win | tie | tie | tie | bid 7.2 / 385 against 6.4 / 397 ms |
| credits wallet | 3,000/s | tie | tie | tie | tie | tie | both refuse too much: 1.4% and 57% |
| rate limit | 3,000/s | tie | win | – | – | tie | the mover refuses 67%; at 20,000/s it beats the elastic object |
| rate limit | 10/s | tie | lose | – | – | **lose** | served 93% against 100%, at over 20 times the cost |
| item drop | 10/s | tie | tie | tie | lose | **lose** | trade p50 93 against 5.7 ms |
| item drop | 300/s | tie | tie | tie | lose | **lose** | trade p99 526 against 306 ms |

"Result" is the worse of the atlas's verdict and the verdict against `both`. The rate limit has no reads, so copies do not apply and the mover stands for `both`. The 13 losses stay losses, since one more rival cannot help.

**Neither control is enough alone.** The mover's reads are far away for 30% of callers. The replicas' writes stay in us-east after the crowd has left.

## What belongs to merge and escrow alone

The atlas's rule looks at p50 and p99. Both can hide the callers in between, so I also kept the mean.

| mean write, 300/s | elastic | `both` | who gains |
|---|---|---|---|
| vote, heartbeat (merge) | 5.6 to 5.8 ms | 70 ms | everybody outside the writer's region |
| mint (escrow) | 22 to 29 ms | 70 ms | the same; eu buyers 41 against 176 ms (seed 1) |
| wallet debit (escrow) | 27 ms | 72 ms | p90 is 7.6 against 219 ms, but p99 is 579 against 305 ms |
| bid, claim (exclusive) | 63 and 71 ms | 66 and 71 ms | nobody |
| trade (exclusive) | 90 to 102 ms | 72 ms | the control |
| ad spend (escrow, always short) | 209 ms | 71 ms | the control |

- **When demand comes from three regions at once, merge matters most.** There a moving writer has nowhere good to go: a mint at 300/s has a p50 of 5.5 against 103 ms. The cell is still a tie, because trades get worse (p99 377 against 219 ms).
- **Escrow pays only while units are plentiful.** When they are short, one distant object is faster.
- **The price** at 300/s is $0.84 to $0.90 against $0.65 per million calls for the item drop.

**The surviving win, looked at harder.** I cut the stock into four objects, each a moving writer with read copies. That design answers every call. The elastic object still wins by the rule, with one of its two settings, on mint p99 (235 against 419 ms). That gap is under 2×, which the atlas calls noise. The mean is firmer: a mint takes 16 ms (seed 1) against 88, at the same price ($0.58 and $0.57). If demand stays in us-east, the two designs tie.

The standard design for this drop already has fast mints (5.6 / 282 ms). It lost in the atlas on looking at items and on trades, which are the two cheap things. So merge beats the controls, and the cheap things beat the standard design. No single rival had both. **I did not build one that does:** stock per region, read copies, and trades at a moving home. It might take the last win too.

## What this changes in PLAN.md, item 2

PLAN.md says item 2 is not worth a week if no win survives both controls. One did, so the stop rule is not met to the letter. **I would still not spend the week now.**

1. **Put the merge of the two patches on hold.** They repair borrowing and copies started too early. Those matter in the wallet, rate limit, pacing and low-load rows. There the standard designs or `both` already win, so the best likely outcome is more ties.
2. **Keep the leader that follows its callers, and local reads.** They give the auction and promo result. An object with only `read` and `exclusive` methods already gets them from this runtime, for 35 to 50% more than the control.
3. **Before any more work on escrow, look for one real workload with all of:** more writes than one object can take, buyers in several regions at the same moment, a shared limit that must hold, and stock that is not nearly gone. Ask this in item 4's interviews.
4. **Narrow the claim** to "accepts writes in several regions at once under one hard limit". Drop "faster for auctions and one-per-user claims".
5. **If someone wants a cheap last check,** build the missing rival above and run the one surviving cell. If it ties, stop work on merge and escrow.

## Reasons to doubt this

- **The controls have no recovery code** because the atlas has no crashes or lost messages. The elastic object has that code, and the verdicts do not count it.
- **The surviving win depends on 1 ms per call**, which is an assumption.
- **The ties depend on a short pause.** With a pause 1 s longer, the control's bid p99 rises from 304 to 1,013 ms, and the elastic object wins again. A new home that takes 5 s to start, slow transfer (1 MB/s) or a slower stream (0.5 s) change little (seed 1).
- **p99 is mostly about the one move** in a run of 30 or 60 s.
- I wrote the controls, and told them how many read copies a region needs.

## What I did not do

- No crashes, no lost messages, no real Cloudflare.
- I did not run the elastic object with the two patches, so how they would do is a judgement.
- I took the elastic object's verdict figures from the atlas's files. The 14 runs that I compared in full gave identical numbers. Its mean and p90 come from one seed in most rows.
- Other demand (`even`, `stays`) was run only for the three winners, as in the atlas, and of those only the item drop at 3,000/s.
- At 3,000/s most leaderboard controls have one seed. Some 20,000/s runs of the elastic object have one seed, and the leaderboard and presence have none.
