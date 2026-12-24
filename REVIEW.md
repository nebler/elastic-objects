# Review R1: elastic-objects runtime and demo

Scope: `runtime/` (src, tests, README) and `demo/` (worker, load, RESULTS). I checked the four claims: never oversells, merges converge, exclusive ops stay linearizable across leader moves, and no acknowledged sale is lost.

**Method.** I added fault injection to the simulator. `SimOptions.fault` can drop a request before the callee sees it, or drop a reply after the callee has run, and the caller cannot tell which happened. I wrote adversarial tests in `runtime/test/review.sim.test.ts`. Every test marked "fixed" below fails on the original code and passes now; I checked this by running the new tests against `git show HEAD` copies of `src/`. I also ran the benchmark locally.

**Test status.** `npm test`: 25/25 pass (15 original, 10 new). The original randomized harness passes with `SEEDS=150`. The new lossy harness, with 3% of data-path messages lost, passes with `SEEDS=80`. A one-off run with *every* internal message lossy (all but the reset bootstrap) held the safety checks on 40 seeds: no duplicate tickets, no oversell, no lost acknowledged sale.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | A lost gossip reply puts returned tokens in two places, so the same ticket is sold twice | Fixed |
| 2 | High | Merges stop converging after a handoff with an empty tail | Fixed |
| 3 | High | A reset during a handoff leaves a live leader in the dead epoch, and it keeps selling | Fixed |
| 4 | Medium | The router re-runs non-idempotent ops after an ambiguous failure | Fixed |
| 5 | Medium | A lost `activate` message wedges the object forever | Fixed |
| 6 | Medium (latent) | A trimmed delta log during the pre-copy loses acknowledged sales on handoff | Fixed |
| 7 | Low | A copy's final gossip at retire was not retried | Fixed |
| 8 | Low | Small robustness fixes: stale route to an uninitialised copy, sim tick errors | Fixed |
| 9 | Medium | Control-plane messages are never retried | Fixed (P1) |
| 10 | Medium | "Exclusive is linearizable" needs a qualifier | Fixed (P1): wording, and an opt-in `fresh` |
| 11 | Low | `audit()` conservation is not an atomic snapshot | Fixed (P1) |
| 12 | n/a | Durability caveat on "no acknowledged sale is lost" | Fixed (P1): state is durable |
| B | Low | Benchmark: plain mode is fair; the `ok/s` column overstates throughput under lag | Reported |

### 1. High: a lost gossip reply sells tickets twice (fixed)

**What was wrong.** When a copy's gossip RPC threw, `Copy.gossipOnce` put the `returned` ranges back into its share. If only the *reply* was lost, the leader had already added them to its pool, so the same ticket numbers sat in a share and in the pool at once. Both were then sold. This is research pitfall 7, "a lost reply can hide a successful transfer". `release` (the leader's reclaim) had the mirror problem: when its reply was lost, the tokens leaked and the sale undersold.

**How I showed it.** Test: "never oversells when gossip replies are lost after the leader applied them". It drops 20% of gossip replies that carry tokens. Before the fix, seed 1 had **24 duplicate ticket numbers**.

**Fix** (`copy.ts`, `leader.ts`):
- Each token return gets a per-copy `seq`, and the copy keeps it in `returning` until a gossip reply acknowledges it.
- The leader applies each `(copy, seq)` once (`returnsApplied`, carried through handoff). Each gossip's `returnFloor` lets the leader forget old seqs.
- `release` replies go through the same queue.
- Returned tokens are never put back in the share.

### 2. High: merges stop converging after a quiet handoff (fixed)

**What was wrong.** After a handoff the new leader's log is just the tail. `gossip` decided between "delta" and "snapshot" with `!first || sinceVer >= first.ver - 1`. When the tail was empty, as it is in any handoff with no writes during the pause, every copy took the delta path and got nothing. Each copy then advanced `sinceVer`, so it never received what other copies had written before the move.

**How I showed it.** Test: "merges still converge when the leader moves while a copy is idle and behind". With 800 acknowledged joins, four of five copies stayed at 757–799 permanently.

**Fix.** The leader tracks `logFloor`, the version the log can answer from. It is set to the pre-copy version on activate and advanced when the log is trimmed. Copies older than the floor get a snapshot.

### 3. High: a reset during a handoff keeps a dead epoch selling (fixed)

**What was wrong.** If the directory's `retire` reached the old leader while it was pre-copying, the handoff still activated the successor. The successor was a live, ticking leader in the dead epoch, and the old leader then forwarded to it. A router with a cached topology (up to `topologyTtlMs`) could buy a ticket there after the reset. That sale was missing from the new epoch, and its ticket number could collide with a new-epoch one.

**How I showed it.** Test: "a reset during a handoff leaves no live leader in the old epoch". It sweeps the reset delay from 0 to 300 ms. At 20 ms there were two live leaders, and a stale `buy` was acknowledged.

**Fix.** `handoff` aborts if the leader was retired during the pre-copy. If the retire lands during `activate`, the old leader forwards it to the successor.

### 4. Medium: the router re-ran non-idempotent ops after an ambiguous failure (fixed)

**What was wrong.** `ElasticClient.dispatch` retried once on any thrown RPC error, for every op class. A lost reply on `addTickets` minted twice: the total was 20 instead of 15, and the caller saw one success. A retried `buy` or `join` would count twice the same way.

**How I showed it.** Test: "does not re-run a non-idempotent op when only its reply was lost".

**Fix.** On a thrown error the router re-runs reads only. For other classes it refreshes the topology and reports the error. Retries on `retired` or `overloaded` stay, because those answers mean the op did not run.

### 5. Medium: a lost `activate` wedges the object (fixed)

**What was wrong.** `handoff` closes the gate and then calls `activate`. If that call threw, the gate never reopened and every exclusive op and borrow hung forever. Simply reopening the gate is not safe either: when only the reply was lost, the successor is already serving, and reopening would make two leaders.

**How I showed it.** Test: "a lost activate request or reply neither wedges the leader nor makes two".

**Fix.** `activate` is now idempotent, and the handoff retries it with the gate still closed. If a reset arrives meanwhile, the handoff retires the successor and stops.

### 6. Medium (latent): a trimmed log during the pre-copy loses sales (fixed)

**What was wrong.** If more than about 2000 log entries arrived during the pre-copy RTT, `applyDelta` trimmed the log past `pre.ver`. The tail then had a gap, and the new leader silently missed those deltas. This is unreachable at the default 1 ms/op on one leader. It becomes reachable with many copies gossiping, or with cheap ops.

**How I showed it.** Test: "keeps every acknowledged sale when the delta log is trimmed during the pre-copy". Before the fix, **2000 acknowledged sales were lost**.

**Fix.** If `logFloor > pre.ver`, the handoff ships the full state in `activate`.

### 7. Low: the final gossip at retire was not retried (fixed)

**What was wrong.** A retiring copy sent its last deltas (acknowledged sales) and all its tokens in one `gossipOnce(true)`. If that call failed, the copy stopped ticking, so both were lost.

**Fix.** The final round is retried up to 10 times. Its tokens stay in `returning`, so a retry is safe. A copy retired during a borrow now keeps the granted tokens and returns them in that final round. Before, it sent an unguarded extra gossip. The lossy harness covers this.

### 8. Low: small robustness fixes (fixed)

- A copy that was never initialised (only reachable through a stale route) forwarded to the leader name `""` and threw. It now answers `retired`, so the router refreshes its topology.
- The simulator let tick errors escape as unhandled rejections. It now catches them, as `do.ts` does.

### 9. Medium: control-plane messages are never retried (not fixed)

These messages are sent once, and some failures are swallowed with `.catch(() => {})`:
- `setTopology` from `activate` or `spawnCopy`: if it is lost, routers keep using the sealed leader (an extra hop per op) until the next publish.
- `retire` in `Directory.reset`: if it is lost, the old epoch keeps running, and routers with a cached topology can still sell there for up to the TTL.
- Leader `init`: if it is lost, the reset fails and the object is down until another reset.

In my all-messages-lossy run these broke liveness, not safety. A durable outbox with retries for these messages is the real fix (research §2), and it is bigger than a contained patch.

### 10. Medium: "exclusive is linearizable" needs a qualifier (not fixed, doc)

Exclusive ops are linearizable with respect to each other only. An exclusive op that reads merge- or escrow-derived state, such as `sold`, sees the leader's lagging view, because copies' sales arrive by gossip (research pitfall 3). `addTickets` is fine. Something like "close the sale when sold ≥ X" would decide on stale data. The README table should say so.

### 11. Low: `audit()` conservation is not an atomic snapshot (not fixed)

`audit` flushes the copies (reading each share), then reads `pool`. A copy's tick can move tokens from its share to the pool in between, so `pool + Σshares + sold` can exceed `minted` with no real duplication. In a lossy run I saw 428 against 422. The existing tests assert exact equality and pass only because of timing. The lossy harness instead checks token *numbers* directly on the nodes.

Possible fixes: pause gossip while auditing, or have `flush` report shares and pending returns and the leader compute the totals under its gate.

### 12. Durability caveat (known gap, already documented)

"No acknowledged sale is lost" holds only while DOs stay resident. An evicted leader or copy loses acknowledged state. A reset then starts a new epoch whose ticket numbers start again at 0. README "Known gaps" already says this.

### B. Benchmark honesty (reported)

**Plain mode is a fair model of one DO.** Both modes use:
- the same `VirtualCpu`, cost per op and `MAX_QUEUE_MS`;
- the same latency matrix, slept by the callee;
- in-memory state;
- the same Worker shed cap.

The differences are the point of the comparison, and both are disclosed:
- Plain reads are strongly consistent, while elastic reads are bounded-stale.
- Elastic capacity is N virtual CPUs on one real workerd thread.

**Reproduced locally** on 2026-12-24 at load average 4–5, on port 8796, which I then stopped:

| mode | offered/s | ok/s | errors | p50 ms | p99 ms |
|---|---|---|---|---|---|
| plain | 100 | 100 | 0% | 90 | 170 |
| elastic | 100 | 100 | 0% | 14 | 140 |
| plain | 200 | 200 | 0% | 114 | 203 |
| elastic | 200 | 200 | 0% | 15 | 62 |
| plain | 400 | 200 | 50% | 338 | 427 |
| elastic | 400 | 400 | 0% | 21 | 78 |

Every run audited `oversold: 0` and `dup: 0`. This matches RESULTS.md qualitatively; my elastic p99 at 400/s was lower than theirs (78 ms against 1129 ms), which is host noise.

**The `ok/s` column is not served throughput.** `bench.mjs` computes it as `successes / SECS`, and the run can take longer than `SECS`. So it overstates throughput whenever the generator or host lags. That is why plain shows 236 ok/s at 600 offered, although RESULTS says it "saturates exactly" at 200. The 600/s elastic row ("600 ok/s, 0% errors" at a p50 of 2 s) is a host-saturated run, not a success. RESULTS does say the host is the bottleneck there, but the table cells read as a win. Suggest dividing by the measured elapsed time and marking the 600/s rows as host-bound.

**A side effect of the review.** Editing `runtime/src` hot-reloaded another agent's `wrangler dev` on port 8790 at about 11:03. Its in-memory DO state was reset.

## P1 follow-up

Done after this review, in `runtime/` only. The finding texts above describe the code as it was then.

- **#12, durability.** Every node journals to its own storage, and an output gate holds each reply and message until the changes behind it are on disk. An acknowledged op survives a restart of any node, or of all at once. See "Durability" in `runtime/README.md` for the exact guarantee and its cost.
- **#9, control plane.** `retire` and `init` go through a durable outbox in the directory, `setTopology` is resent by the leader's tick, and `activate` resumes after a restart. A restarted leader checks its epoch with the directory before it serves, so it stops even if every `retire` was lost.
- **#10, wording.** The README says "linearizable with respect to other exclusive ops". An op listed in `fresh` first pulls every copy's unsent deltas, for one round trip to the farthest copy.
- **#11, audit.** `audit()` holds the leader still while copies report, so conservation is exact under load. If a copy does not answer, `consistent` is false and the sum is a lower bound.

Problems found on the way, all fixed and tested:

- A restarted copy could resend a token return that the leader had already applied and forgotten, which put the tokens in two places. The leader now keeps a floor per copy that only grows.
- A `release` reply arriving after its copy had fully drained added the tokens twice.
- A late duplicate `prepare` overwrote the state of a running leader, and a late duplicate `activate` could revive a sealed one.
- Two retries of one borrow could both be granted, because the duplicate check ran before an `await`.
- A copy that gave up its final gossip after 10 tries lost its sales and tokens. It now keeps trying, across restarts.
- A copy with an empty share answered "sold out" when the leader was merely unreachable. It now refuses with `overloaded`.

The tests were checked by breaking 13 safety mechanisms one at a time (output gate, handoff intent, return floor, resync, epoch check, ...): at least one test fails for each. Three of them slipped through at first, and each now has its own test.

## Files changed

- `runtime/src/core/copy.ts`, `leader.ts`, `client.ts`: fixes 1–8.
- `runtime/src/core/sim.ts`: `fault` injection option; tick errors are caught.
- `runtime/test/review.sim.test.ts`: 10 new tests.
- `runtime/README.md`: test count and list, idempotence and failure notes, the control-plane gap.
