# Runtime bugs and design gaps found by the limit experiments

> **Update, later on 2026-12-24:** all of these are fixed, and `npm run bugs` passes 13 of 13. See "Round 2" in `REVIEW.md`. The text below describes the runtime as it was when the experiments ran.

Every item has a minimal test in `tests/bugs/bugs.test.ts`. A test asserts the behaviour we want, so it **fails while the bug exists**. Run them with `npm run bugs`. All of this is in the simulator; `runtime/` was not changed.

Two states of the runtime were tested on 2026-12-24:

- **before**: `runtime/src` at 13:50, in memory only (commit state)
- **after**: `runtime/src` after 14:14, with worker P1's journal, crash recovery and retries (the exact hash is in RESULTS.md)

| # | Severity | What goes wrong | before | after |
|---|---|---|---|---|
| B9 | **High (safety)** | a late duplicate of a gossip message sells units twice | fails | **fixed** |
| B10 | **High (safety)** | a late duplicate of `prepare` rolls a live leader back | fails | **fixed** |
| B11 | **High (safety)** | a late duplicate of `init` wipes a copy's own writes | fails | **fixed** |
| B12 | High | a borrow whose answer is lost in a partition loses its units for good | fails | **fixed** |
| B1 | High | ops throw when the directory is unreachable, even with a live local copy | fails | **fixed** |
| B8 | High (cost) | a cold object never hibernates | fails | **open** |
| B2 | High (latency) | a "local" read waits for the directory every 200 ms | fails | **open** |
| B4 | High | a call that hangs freezes purchases everywhere | fails | **open** |
| B3 | Medium | an order for many units is refused for ever while the units are free | fails | **open** |
| B13 | Medium | a dead copy stays in the routing table, and its region's reads fail with it | not run | **open** |
| B6 | Medium (contract) | `maxStalenessMs` does not bound how old the data is | fails | **open** |
| B5 | Medium (contract) | `stalenessMs` is wrong by exactly the clock error | fails | **open** |
| B7 | Low | a leader move pauses for two round trips instead of one | fails | **open** |

## Open

### B8. A cold object never hibernates
The leader calls `setTick(gossipMs)` and never turns it off. An object with no traffic still ticks 1,200 times a minute, and `do.ts` re-arms a 5 s alarm for as long as the tick is on. A pending `setTimeout` keeps a Durable Object in memory, so it is billed around the clock: about **$4.74 a month for an object nobody uses**, against about $0 for a hibernated plain one. This is an estimate from list prices, not a bill.
**Fix idea:** stop the tick once there are no copies, no demand and nothing owed. Any message can start it again.

### B2. A "local" read waits for the directory
`ElasticClient.topology()` makes the request that finds the cache stale wait for the refresh. The cache lives 200 ms. A router that sees 1 read/s in asia waits on 75% of its reads, and its p50 is 186 ms although the copy next to it answers in 3.5 ms. Workers run many isolates, each with its own cache, so low rates per isolate are normal.
**This is hidden today.** The client sends the topology call with `from = config.home`, so both the simulator and the local demo charge it 2 ms from every region. My harness sends it from the client's own region.
**Fix idea:** answer from the old topology and refresh in the background. A stale route is already handled (`retired` triggers a refresh).

### B4. A call that hangs freezes purchases everywhere
No call has a timeout. When the pool is dry, `leader.reclaim` waits for *all* holders, and every borrow waits for that one reclaim. If one holder's region is cut off and the call hangs instead of failing, nobody anywhere can finish a purchase until the region is back: 28.5 s in the test, for a 30 s partition. With calls that fail after 1 s, the damage stops at about 1 s.
**Fix idea:** put a deadline on each `release`, and hand out what has arrived without waiting for the slowest holder.

### B3. Orders for many units starve
`borrow` never grants more than half the pool, and `escrowOp` tries twice, so a copy gets at most 8 + 4 of the last 16 units. An order for 16 fails, the copy keeps 12, and the next order starts from there. In the test 20 orders in a row are refused over 20 s, although 16 units are free and nobody else is buying.
**Fix idea:** when the request states a `need`, grant it whole if the pool has it. Otherwise run the order at the leader after a full reclaim.

### B13. A dead copy stays in the routing table
The leader has no failure detector. A copy is dropped only when its region's demand falls below 5 ops/s, and exclusive ops from that region keep the demand up. After the eu copy dies for good, **100% of eu reads fail for as long as the region sends about 5 exclusive ops/s**. With no exclusive ops it heals after 5.7 s. The router retries the same dead copy instead of the next region.
Cloudflare normally restarts a lost object, so this needs a wedged object or a broken region.
**Fix idea:** the router avoids a target that just threw. The leader unlists a copy it has not heard from in a few heartbeats, but keeps its share on the books.

### B6. `maxStalenessMs` does not bound how old the data is
`stalenessMs` is the time since this copy last heard from the leader. It ignores writes that other copies have acknowledged but not yet sent. With `maxStalenessMs = 1000` and 1 s gossip, reads miss writes that were acknowledged up to 2.2 s earlier, and 98–99% of all reads are older than they report.
**Fix idea:** say "time since last sync" in the docs, or have the leader return the oldest sync time over all copies.

### B5. `stalenessMs` is wrong by exactly the clock error
A copy subtracts the *leader's* timestamp from its *own* clock. A copy that is 5 s slow reports 0 ms and skips the forced sync, even after 4 s without contact. A copy that is 5 s fast thinks it is always stale, so every read syncs first (p50 56 ms instead of 3.5 ms).
**Fix idea:** the copy records its own clock when it *sends* the gossip, and measures from there. That is correct at any skew.

### B7. A leader move pauses for two round trips
`activate` waits for `publishTopology()`, a call to the directory, before it answers. The pause is therefore RTT(old, new) + RTT(new, directory): 360 ms for eu → asia, where 210 ms would do.
**Fix idea:** answer first, then publish. The old leader forwards in the meantime.

## Fixed by P1's changes while I was testing

I found these on the *before* state. They are kept as regression tests, because P1's suite may not cover duplicated messages.

- **B9.** The leader forgot a token return once the copy's `returnFloor` had passed it. A copy of that gossip arriving later was applied again, so its units went back into the pool after they had been sold elsewhere. With 10% of gossip delivered twice, up to 2 s late: **82 units sold twice in 10 runs**. The same can happen without a duplicate, if a request reported as failed arrives after its retry.
- **B10.** `prepare` overwrote the state of a leader that was already serving. With every `prepare` delivered twice: 2,265 acknowledged writes lost and 985 repeated exclusive results in 10 runs.
- **B11.** A second `init` reset a copy to the old snapshot, and its counter slot was then used again. 641 acknowledged merges lost in 10 runs.
- **B12.** After three failed attempts a copy asked with a new request id, and the grant already made under the old one belonged to nobody. 83 and 92 of 2,000 units were lost for good in 2 of 12 runs.
- **B1.** `topology()` threw when its refresh failed, and so did `client.call`. With us-east cut off and 1 op/s per region, only 17% of reads succeeded although each region had a live copy. It is 100% now.
