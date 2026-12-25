# Failover: exact operations that survive the loss of a region

Spike of 2026-12-25 on runtime `322d6dd`. Code: [`experiments/failover/`](../experiments/failover/). Nothing was deployed.

Labels: **simulated** is the real core plus the patch on the virtual clock, with assumed latencies (65 to 260 ms between regions), 2 ms per disk commit and 1 virtual CPU ms per op. **Model** is an exhaustive search of a small abstract model. **Arithmetic** is list prices times counts.

## Recommendation

**Keep the leader's journal in three small Durable Objects in three regions ("vaults"), and let a write count once two of them have it. Another region can then take over by itself.** Make it an option per object class, off by default.

This is multi-Paxos, with one property that makes it small here: *the vaults implement the runtime's existing storage interface.* The journal already holds back every answer until its write is durable, and a leader already rebuilds itself from its journal. So a takeover is a restart on another machine, and the crash-safety work of the last three review rounds carries over.

For **units held by a dead copy** there are two settings, and the choice belongs to the product:

- **Default:** leave copies as they are and bound the loss by the share size. The units are never sold twice.
- **`witnessCopies`:** copies keep their journals in the vaults too. A dead copy is then recovered exactly, without clocks. Every local `take` now waits for a second region.

| | Today | With vaults |
|---|---|---|
| Exact calls after the leader's region is cut off (simulated, 20 seeds) | never resume | **resume after 3.5 s (median), 4.2 s (worst)** |
| `take` calls that succeed in the 20 s after the cut | 3.8% | 96.4%; 100% if shares cover 15 s |
| Exact call from the leader's region, p50 at 20 calls/s | 5 ms | **117 ms** |
| Exact call from elsewhere, p50 | 110 ms | 253 ms |
| `take` from a local share, p50 | 5 ms | 5 ms |
| An hour of rest | nothing | nothing |

The price is the third row. An exact call must reach a second region before it is answered, and no design avoids that.

## 1. Design space

**What the host gives.** Cloudflare says that a Durable Object's writes go to [five followers in different data centers, and count after three confirm](https://blog.cloudflare.com/sqlite-in-durable-objects/). Before it starts a replacement, it tells the followers to stop confirming writes of the old instance. So one object already fails over between *nearby* data centers. [Uniqueness is checked when an event starts and when storage is accessed](https://developers.cloudflare.com/durable-objects/platform/known-issues/); an old instance that touches no storage may finish its event without noticing.

**What it does not give.**

- I found no statement about losing a whole region, and no recovery time. The followers are nearby, and an object [does not move after it is created](https://developers.cloudflare.com/durable-objects/reference/data-location/).
- **A Durable Object in another region cannot safely take over from one that is merely unreachable.** It has another ID and another disk. It can neither read the old one's storage nor stop it from confirming writes. I found no API for either.

So a library must put the data and the fence somewhere else before the failure.

| Design | Safe because | Gains | Cost per exact op | Cost at rest | Library or engine |
|---|---|---|---|---|---|
| **a. Lease, state on the leader's disk** | The old leader stops when its lease ends, *if* clocks run at nearly the same rate | Little: the new leader has no data. Exact ops would restart from an old state | None | None | A library can do it, but it loses acknowledged writes |
| **b. Quorum of vaults** (recommended) | Two majorities share a vault. The old leader's writes are refused where they land | Any minority of regions may be lost | One trip to the nearest other vault, 3 messages, 6 rows | 3 stored copies, no timers | **Library.** An engine does it cheaper |
| **c. External lock or consensus service** | The service elects one leader. It must also hold the data, or check a fencing token on every write | As b, if it holds the data. A lock alone equals a | A trip to that service | Its own | Library, plus a second platform to trust, pay and run |
| **d. No failover; shares cover the gap** | Shares are disjoint, as today | `take` goes on for as long as the share lasts. Exact ops, borrowing and "none left" stop | None | None | Library, today (config only) |
| **e. Replicate only the unit bank** | As b, for units | Borrowing resumes. Exact ops do not | As b, for borrows only | As b | Library |

- **(d) is a complement, not an alternative.** With shares for 15 s of demand and *no* failover, 77% of takes succeed in the first 20 s, and then they stop. With failover and the same shares, 100% do. Size `lowWaterMs` (not `horizonMs`) above the failover time: a share is refilled only when it falls below that mark. Larger shares strand more when a copy dies (section 3).
- **(e) saves nothing.** A borrow happens about once per second of demand, so it hardly matters in either design. An exclusive method may also take units and set a field in one step. Two separate logs would break that. A budget without exclusive methods gets (e) for free from (b).
- **(b) without a separate vault object per region** (candidates that vote *and* serve, as in Raft) saves three objects, but every vote would then wake a full replica.

## 2. The protocol

Vaults are named `<object>/vault/<region>`, so anybody who knows the object can find them without the directory.

- **Ballot:** `(epoch, generation, incarnation, name)`. The epoch is the life of the object, as today. The generation is the number in the leader's name. The incarnation grows with every restart of one leader.
- **Vault state per log:** the highest ballot promised, the ballot and index of the rows it holds, and the rows. It keeps the *table* the rows add up to, not a list of entries.
- **Write:** the leader sends the journal's rows with its ballot and the next index. A vault refuses a lower ballot. A gap makes it ask for the whole table. Two confirmations make the write durable.
- **Takeover:** ask everybody "would you?" (nothing changes), then collect promises from a majority, take the table with the highest ballot and then the highest index, write it back under the new ballot to a majority, and start the ordinary leader on it.
- **Lease:** each accepted message gives the leader 3 s on that vault's own clock. Until then the vault promises nothing to another node. The leader counts from when it *sent*, and only up to 2.71 s.
- **Detection:** when a lease runs out, a vault starts a leader in its own region. Vaults go one after the other, the one in the lost region last. A leader that goes to sleep gives the lease back, so a sleeping object has no timer. If a sleeping leader is lost, the first caller that gets no answer asks a vault for a new one (2.2 s, simulated).
- **Planned move:** finish what runs, give the lease back, let the target take over. Unlike today's handoff it can be called off at any point.
- **Routing:** routers and copies ask the vaults who leads. An answer is only a hint. New routers therefore work while the directory's region is gone.

## 3. Units held by a dead copy

**A limit that no design avoids.** If a copy may sell a unit without telling anybody outside its failure domain, then nobody outside can tell that unit from a sold one once the copy is silent. So **units at risk = units a copy may sell without asking**. The choice is only how large that number is, and what a sale waits for.

| Design | A sale waits for | Lost if the copy never returns | Assumes |
|---|---|---|---|
| Today | its own disk | the whole share, and its unreported sales; "none left" is blocked | the disk returns |
| `escrow.leaseMs` (exists) | its own disk | the same, but "none left" can be said | a bounded clock *rate*; a wrong clock makes "none left" early, never an oversell |
| Smaller shares | its own disk, and more often a borrow | less | – |
| 1. Leader records each sale first | a trip to the leader | nothing | the leader survives (section 2) |
| **2. Journal in the vaults (`witnessCopies`, spiked)** | the nearest other vault | **nothing** | a majority of vaults; no clock |
| 3. Mixed: at most E unreported units | its own disk, until E sales are unreported | at most E units, and the unreported writes | as 2, and that shares are sold in a fixed order |
| 4. Holds that expire: a take is void unless it is confirmed in the vaults by time T | its own disk; the *confirmation* waits | nothing after T | everybody who accepts a hold checks T; clock *offset* within a stated bound |

- **A time limit alone does not make units reusable.** A copy sells unit 7 at 0.9 s, confirms it to the buyer, and is cut off before it reports. Its share expires at 1.0 s. Reissuing unit 7 sells it twice, with perfect clocks. The limit works only if the *buyer's* right expires too (design 4), which suits reservations and agent budgets but not tickets.
- **Design 3 is the best long-term shape** and is not built. The copy sends its journal to the vaults without waiting, and waits only when more than E units are unreported. After a loss, the first E units of its recovered share are written off and the rest are sold again. A method above some value could always wait. It needs a fixed order of sale, and every other token movement must wait for the vaults.

**Simulated** (a region that sells 100/s is destroyed with its disks):

| Shares cover | Units its copy held, median / worst | Not witnessed | Witnessed |
|---|---|---|---|
| 1 s (default) | 35 / 45 | never sold again | all back after 5.5 s |
| 5 s | 212 / 231 | never | not run |
| 15 s | 603 / 1,781 | never | all back after 5.5 s |

5 s of the 5.5 are `copyDeadMs`, the time before the leader gives a copy up. The two columns are separate runs with 5 and 10 seeds; the held units are from the unwitnessed runs.

**What witnessing costs:** p50 of a `take` rises from 5 ms to 106 ms at 20 calls/s and 172 ms at 200/s. A region that is cut off can no longer sell its share. Use it where a stranded unit costs more than 150 ms, for example large budgets with few spends.

## 4. Safety argument

Write *b* < *c* for the order of ballots.

**Vault rules.** (V1) A vault promises *b* only above every ballot it has promised. It never promises one `(epoch, generation)` to two names. (V2) It takes rows under *b* only if it has promised nothing above *b*, and only without a gap. (V3) What an answer says is on disk before the answer leaves. (V4) While a lease it gave runs on its clock, it promises nothing to another name.

**L1. One writer per ballot.** An elected node has promises from a majority. Two majorities share a vault, and by V1 that vault gives a ballot once.

**L2. Committed rows are never lost.** *If a majority took the rows up to index i under b, every node elected with c > b starts from a table that contains them.* By induction over ballots. The electing majority of *c* shares a vault *v* with the majority that took *i*. At *v*, taking came before the promise of *c* (V2), so *v* reported a table of a ballot *d* with *b* ≤ *d* < *c*. The new leader picks the highest reported ballot *e* ≥ *d*. If *e* = *b*, it picks the longest table of *b*, and tables of one ballot are prefixes of each other. If *e* > *b*, the table of *e* contains the rows by induction.

**L3. An old leader cannot commit.** Once *c* is elected, a majority refuses *b* (V2). A row that *b* has on a minority may survive or not. Nobody was told about it.

**L4. A takeover equals a restart.** By L2 the new leader holds a table that the old leader's disk could have shown after a crash. The runtime's contract already covers that, including tokens in transit, idempotency keys and unfinished retirements. A restart does not change the node's name or clock, and a takeover does. That matters in four places:

1. *Writer slots.* The new leader writes under its own name, as after a handoff.
2. *Ages of idempotency keys.* The old clock dated them. The new leader takes the youngest for new, so no key looks older than it is. Otherwise a key could be forgotten early and its call run twice.
3. *Topology.* The generation is higher, and the version is raised so that copies pass the news on.
4. *Staleness.* It counts every copy as unheard until it hears it.

**L5. No unit is in two places.** A grant leaves the leader only after its row is committed (L4, output gate). By L2 every later leader knows it. Returns are applied once per copy and number, in the same rows.

**L6. A keyed call runs once.** If an answer left, the key and the effect were in one committed row. If not, the successor either finds the row and answers from it, or finds nothing and may run the call. An old leader cannot have told anybody otherwise.

**L7. Answers that write nothing.** A read, a refusal, "none left" and a gossip reply prove nothing by L3. The leader sends them only if its lease was valid *after* it made them, or else after one more round to a majority. The lease is safe if the leader's 2.71 s end before the vault's 3 s: `leader's time ≤ lease × (1 − d) / (1 + d)` for clock rates within ±d (5%). Clock *offsets* do not matter.

**L8. A dead copy is recovered exactly (`witnessCopies`).** The leader takes over the copy's log with a higher ballot. By L3 the copy can acknowledge nothing more. By L2 the table holds every sale that it did acknowledge, so every other unit was not sold. The leader applies this as the copy's final message and commits before it marks the log as finished. A second attempt repeats a message that counts once.

**Only L7 uses a clock.** With clocks outside the bound, reads and refusals can be wrong, but no write is lost or doubled.

### Assumptions

1. A vault that has answered keeps what it stored. At most a minority of vaults is ever lost.
2. The host runs one instance per vault name for storage, as Durable Objects do. An old vault instance can still give a lease in an event that began before its replacement started. That is covered: a new instance waits a full lease before it promises anything.
3. Clocks run within ±5% of true speed over 3 s. This is needed only for reads and refusals.
4. The regions of the vaults fail independently. **Location hints are a best effort**, and `sam` [currently runs elsewhere, such as in eastern North America](https://developers.cloudflare.com/durable-objects/reference/data-location/). Check where vaults really run.
5. Nodes follow the protocol (no Byzantine faults), and the secret keeps others out.
6. `reset`, `create` and `destroy` still go through one directory. It gives out epochs.
7. For progress: a majority of vaults can reach each other and the caller, and deadlines exceed round trips.

## 5. What was checked

| Check | Result |
|---|---|
| Model, all schedules, 3 vaults: 2 ballots × 3 rows; 3 ballots × 1 row | 172,870 and 802,764 states, L2 holds. Messages may be late, repeated or lost |
| Model with a rule removed: any table, no fence, one vault as majority | Each violates L2 |
| Random runs of 40 s, seeds 1 to 100 | No violation. 133,775 calls acknowledged, 945 cuts, 1,203 crashes, 525 leaders |
| The same with witnessed copies, one of them lost for good, seeds 1 to 100 | No violation. 124,531 calls acknowledged, 964 cuts, 1,193 crashes, 490 leaders |
| Runtime's own simulator tests on the patched core, failover off | 178 of 179 pass. The other one looks for a file of `examples/`, which `build/` does not contain |

Each random run cuts regions off, crashes leaders, vaults and copies, loses 2% and repeats 2% of the messages up to 3 s late, moves the leader, and sets clocks up to 2 minutes apart at rates up to ±5%. It checks from outside: units are sold once, acknowledged calls are in the final state, exact calls respect real time, keyed calls run once, refusals and reads are as fresh as they say, and two leaders never hold a lease at once.

**The clock assumption is load-bearing.** With the old leader's clock at 0.3 of true speed, it kept answering its own region after its successor had started. Clients got refusals and reads that missed acknowledged writes, and two leaders held a lease. The books still balanced. The same schedule at 0.95 shows no problem. Tests: "what the promises rest on".

**The harness can see mistakes.** It reports problems if one vault is taken for a majority, and if vaults accept rows from a replaced leader. It also found five defects in the spike itself, now fixed:

- a late reply that revived a lease already given back;
- a waiting candidate that deposed a healthy sleeping leader;
- a replaced copy that answered "I have nothing", so that its sales were lost;
- a recovered copy that never finished if it had been draining;
- candidates that split the votes again and again.

**Simulated, in detail:**

| Leader's region cut off | First exact success after, min / median / worst | Exact calls ending as `unknown`, per run (800 sent) |
|---|---|---|
| Today | never (5 seeds) | 800 |
| Lease 5 s | 5.4 / 5.5 / 6.2 s | 85 |
| **Lease 3 s** | **3.3 / 3.5 / 4.2 s** | 42 |
| Lease 1.5 s | 2.0 / 2.6 / 2.7 s | 21 |
| Lease 3 s, only the leader is lost | 2.7 / 2.9 / 3.7 s | 8 |
| Lease 3 s, five vaults | 3.4 / 3.6 / 4.4 s | 42 |

| 10% exact calls | Exact from the leader's region, p50 / p99 | `take`, p50 / p99 | Messages per call | Rows per call |
|---|---|---|---|---|
| 20/s, today | 5 / 6 ms | 5 / 6 ms | 1.97 | 1.98 |
| 20/s, vaults | 117 / 148 | 5 / 82 | 3.35 | 3.94 |
| 20/s, vaults for copies too | 81 / 125 | 106 / 516 | 6.22 | 8.76 |
| 1,000/s, today | 6 / 7 | 6 / 18 | 1.05 | 1.03 |
| 1,000/s, vaults | 127 / 178 | 6 / 230 | 1.06 | 0.93 |

- The journal has one commit in flight, so an op may wait for the one before it. That is most of the gap between 117 ms and one trip (about 80 ms with jitter). Commits in a pipeline would close it.
- Rows per call fall at high rates because one commit carries many calls.

**Money (arithmetic, [list prices](https://developers.cloudflare.com/durable-objects/platform/pricing/) as recorded in `research/implementation.md`):**

| | Extra |
|---|---|
| One exact commit | 3 requests and 6 rows: about $6.50 per million. 3 of the rows only hold the index and could be merged |
| An object that is active all month | three more resident objects, about $12, plus about $3 for heartbeats and alarms |
| One exact call to a sleeping object, until it sleeps again | 35 instead of 6 messages, 42 instead of 9 rows (simulated): about $47 instead of $10 per million |
| An object at rest | three more copies of its state: $0.60 per GB-month. No message, row or timer in a simulated hour |

## 6. Patch plan for the runtime

[`core.patch`](../experiments/failover/core.patch) changes about 340 lines in six files. [`core/`](../experiments/failover/core/) adds `vault.ts` and `quorum.ts` (670 lines). With `vaults: []` no new path runs. The runtime has changed since `322d6dd`: on the working tree of 2026-12-25 one hunk in `leader.ts` and one in `sim.ts` no longer apply and need a merge by hand.

| Step | Files | Tests to bring along |
|---|---|---|
| 1. Names, config, `NodeStorage.list`, clock rates in the simulator | `node.ts`, `sim.ts`, `do.ts` (`list`, and alarms for vaults) | config refuses 2 or 4 vaults |
| 2. The vault and the quorum storage, unused | `vault.ts`, `quorum.ts`, `host.ts` | the model; vault rules one by one; a real workerd test |
| 3. The leader on top of it: takeover, lease, `stepAside` | `leader.ts` | the six tests under "a lost leader", both clock tests |
| 4. Finding the leader | `client.ts`, `copy.ts` | region destroyed; sleeping object |
| 5. **Lifecycle, not in the spike:** `destroy` and `reset` write their epoch to a majority of vaults before they answer | `directory.ts`, `vault.ts` | today's `destroy` tests with failover on |
| 6. `witnessCopies` | `copy.ts`, `leader.ts` (`reap`) | "a lost copy", random runs with `--lose` |
| 7. Turning it on for objects that exist: one handoff from the local journal to the vaults, and back | `leader.ts`, `journal.ts` | a rolling deploy with both kinds of leader |
| 8. Add failover to `stress.sim.test.ts` | tests | 250 seeds, as in round 3 |

Steps 1 to 5 belong together: without 5, `destroy` can miss a leader that is just being elected. The contract needs new sentences for "deadline", "silent leader", "lease" and "idle", each with a test. Pipelined commits and merged index rows come after.

## 7. What to promise

**Once steps 1 to 5 are merged and measured on deployed objects:**

> With failover on, exact operations resume within 10 seconds after the leader's region is lost, if two of the object's three vault regions can reach each other and the caller. No acknowledged operation is lost, and no unit is sold twice. A call in flight at that moment may end as `unknown`; with an idempotency key the client repeats it safely.

The simulation says 3 to 5 s. The rest is margin for things nobody has measured: cold starts, real placement, timer delays.

**Always say:** exact calls become slower by a trip to another region. A copy that dies takes its share out of sale, unless copies are witnessed: 0.7 s of its demand on average and up to 2 s at 100 to 500 sales/s ([limits](../experiments/limits/RESULTS.md), simulated).

**Do not say:** "zero downtime", "multi-region strong consistency at local speed", or any availability percentage.

**Until then,** the honest promise is the current one: exact operations stop while the leader's region is away. For a budget product, `lowWaterMs: 8000, horizonMs: 15000` lets a region spend for several seconds without a leader, and puts up to 15 s of its demand at risk if it dies.

## 8. What must wait for an engine

- **Cheap commits.** An engine already replicates every write. If one of its followers were in another region, the vaults, their messages and two thirds of the rows would go.
- **Failover under a stable name.** The library has to route around a dead name. An engine can restart the same actor elsewhere and fence it in storage, without a lease for reads if its gateway checks the generation.
- **Verified placement**, so that three vaults are really three failure domains.
- **Copies that ship their log as storage does.** That makes design 3 of section 3 nearly free.

## 9. Remaining holes

1. **Lifecycle calls need the home region.** While it is away, nobody can create, reset or destroy. Until step 5, a leader elected during a `destroy` may be missing from `silent`.
2. **A vault that promised to a candidate that then failed** takes nothing from the current leader until the next election. "Would you?" makes this rare. The leader should notice and re-elect itself.
3. **The set of vaults is fixed.** Replacing a region needs a membership change, which is not designed. Changing `vaults` in a deploy is unsafe.
4. **Tables travel whole** on an election and to a vault that lagged far behind. Each vault also keeps the table in memory (128 MB limit).
5. **Each router's first calls after a loss** can wait for their full deadline and end as `unknown`.
6. **Unwitnessed copies** still strand their share, and exact methods with `sees: "acknowledged"` still wait for a dead one.
7. **Not run on workerd or deployed.** Turning it on for existing objects and mixed versions were not tested.

**Found on the way, in today's runtime:** a keyed merge with `first: true` runs twice if the transport delivers it twice, and the copy had to forward the first delivery to the leader. The router sends it once, but Cloudflare's runtime [retries some failed calls](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/). I did not check whether it can deliver one twice. Fix: a copy that forwards such a call first records that it will never run the key. Test: "found on the way, without failover".

## Reproduce

In `experiments/failover`: `npm ci`, then

```sh
npm test                                          # SEEDS=50 for more random runs
npm run model                                     # about 2 minutes
npm run measure                                   # SEEDS=20; or one of: window, steady, idle, lost
npx tsx src/stress.ts 1 100 [--witness --lose]    # from seed 1, 100 seeds
npm run test:runtime                              # the runtime's tests on the patched core
```

`setup.mjs` builds the patched runtime in `build/` from commit `322d6dd`, `core.patch` and `core/`. After a change in `build/`, `npm run patch` saves it.
