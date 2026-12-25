# Which workloads does an elastic object fit?

Run on 25 December 2026 on commit `0242e09`. Code, method and every number: [`experiments/atlas/`](../experiments/atlas/). Latencies are **simulated**, dollars are **modelled**, and nothing was deployed. Nine objects were compared with one central object (1,000 calls/s, an assumption) and with the simplest standard design for each workload.

## Verdict

**Of 27 cells, the elastic object wins 3, ties 11 and loses 13.** A tie means: build the simpler one.

- It **never broke a rule** in 178 runs, without crashes or lost messages.
- It beats a central object almost everywhere on median latency: about 5 ms against 105 ms.
- It rarely beats the standard design. An object per region that reports to a hub twice a second is as fast, and is under 100 lines.
- **At 10 calls/s it never wins**, and with these settings costs 3 to 23 times a central object.

## The map

Three regions. Halfway, 70% of the demand moves from us-east to asia. Medians of 3 seeds. The win rule was fixed before the full run.

| workload | 10/s | 300/s | 3,000/s | why (elastic against the standard design) |
|---|---|---|---|---|
| live reactions | lose | tie | tie | a vote takes 5.6 ms in both; regional counters with a roll-up do the same job |
| auction, soft close | lose | **win** | tie | 300/s: a bid takes 5.7 against 100 ms, because the leader follows the bidders. 3,000/s: bid p99 385 against 218 ms |
| leaderboard, top 10 | lose | tie | tie | a submit takes 5 ms in both. A top-10 read costs 2 ms of real CPU at 1,000 players and 63 ms at 30,000 |
| rate limit with refill | tie | lose | tie | p99 726 against 5 ms at 300/s; it hands out 1 to 3 points more of the limit |
| ad budget pacing | lose | lose | lose | always short of money: p99 933 against 8 ms at 300/s; 2% of calls refused at 3,000/s |
| game economy | tie | tie | **win** | 3,000/s: looking at an item takes 3.8 against 97 ms, a trade 8 against 99 ms, a mint 6 ms in both |
| room presence | lose | tie | lose | 3,000/s: a heartbeat's p99 is 879 against 5 ms, because a count looks at everybody who was ever there |
| promo code, one per user | lose | **win** | lose | 300/s: a claim takes 6.5 against 105 ms. 3,000/s: "one per user" needs the leader, and 37% of calls are refused |
| credits wallet | lose | lose | tie | as fast while there is money; near empty, p99 579 against 210 ms. At 3,000/s both refuse too many calls |

**Two of the three wins are fragile.** I ran the winners again with other demand:

| | demand moves | demand stays in us-east | a third in each region |
|---|---|---|---|
| auction, 300/s | win | tie | **lose** |
| promo code, 300/s | win | tie | tie |
| game economy, 3,000/s | win | win | tie: a look takes 3.7 against 107 ms, but a mint's p99 is 204 or more against 8 ms |

The auction and the promo code win only because the leader moves to where the callers are. Copies and escrow have nothing to do with it. During the move a promo claim takes 95 ms.

**A bigger central store removes the capacity argument.** One Redis or database that takes 20,000 calls/s answers everything at 3,000/s, at 100 to 110 ms. Against that, the game economy is a trade as well: far better medians, but a trade's p99 is 371 against 220 ms.

## Where it is the right tool

1. **A capped drop that everybody looks at and trades: game items, tickets with resale.** This is the only robust win. It needs all of: one hot object, callers in several regions, a stock well above a few seconds of demand, and items that are read from every region.
2. **Contested exclusive writes whose crowd moves around the world:** a global auction, or one-per-user claims below about 1,000 a second. The useful part is the moving leader. This is a hypothesis for interviews, not a proven fit.

There is no third.

## Where it is not

- **Ad pacing and rate limits.** They run at the limit by design, and escrow is slow exactly there. A budget per region, adjusted every second, is faster and simpler.
- **Prepaid wallets.** This agrees with [benchmark.md](benchmark.md). My simple rival has no hard bound, though: with a thin margin it overspent by 7 cents on one of three seeds. Take the elastic object only if that is unacceptable and a central check is too slow.
- **Presence and big leaderboards.** State only grows, and reads look at all of it.
- **"One per user" at high rates.** Split by user instead.
- **Anything at about 10 calls a second.**

**For the plan:** demo the item drop with trades, not a counter or a budget. Interview people who run game economies, drops with resale, and global live auctions. Ask first whether their crowd really moves or is spread out, and whether 100 ms on a write costs them anything.

## Friction log, in short

The full log is in the [README](../experiments/atlas/README.md#friction-log).

- **No broken promise and no failing seed.**
- **One performance fault: a scarce quantity falls back to one object.** Waiting calls are forwarded to the leader, which asks every holder. Bare reproduction at 2,500 calls/s for 1 to 39 units, with supply for 70%: p99 is 1,579 and 1,041 ms (seeds 1 and 2), against 36 and 27 ms with plenty. Run `TAKE=20 npx tsx src/repro-scarcity.ts`. No setting that I tried fixed it.
- **Missing:** a top N or a count without looking at every key (2 µs each, **measured**; the simulator charges a flat 1 ms and hides it), forgetting a key of `each`, and refills by the clock.
- **Compiles and is wrong:** "one per user" as a merge, and a `close` that stores the tally it sees. The checker found both, on every seed.

## Reasons to doubt this

- **The simulator is this project's own.** 1 ms per call and 2 ms per commit are assumptions, and the 3,000/s column depends on the first.
- **I wrote the rivals**, and told them each region's peak. They have no recovery code; the elastic object does. That is worth something this table does not show.
- **I changed two rivals after seeing results.** The promo code's got a read cache, which made the elastic object look worse. The wallet's got a wider margin, which stopped its overspending. I also made cron calls and top-ups repeat after a refusal.
- **Three seeds**, and one for presence at 3,000/s. Treat a p99 that differs by less than 2× as noise. That applies to the auction, where the elastic p99 is 1.4× worse in the cell it wins.
- **Traffic is invented**, steady, and in three regions. The verdict takes the better of two settings for the elastic object.
- **Not tested:** crashes, lost messages, real Cloudflare, WebSocket fan-out for rooms and auctions, and state larger than about 25,000 items.
