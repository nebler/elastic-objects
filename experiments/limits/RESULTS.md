# Where elastic objects stop working

I pushed each axis until the primitive broke or stopped paying off. In short:

- **Works well:** hot objects that are mostly reads, merges and purchases, with stock well above a few seconds of demand.
- **Stops paying off:** when the exclusive share of traffic passes the share that the hottest key would have in a split design.
- **Breaks:** on rules that link several items, on orders for many units near sell-out, and on cost when most objects are idle.
- **Safety held** in the current runtime: no fault I injected sold a unit twice or lost an acknowledged write, as long as every crashed object came back. The earlier runtime failed three of these tests ([BUGS.md](BUGS.md)).

## How to read the numbers

- **sim** means simulated: the real `runtime/src` code on the deterministic simulator's virtual clock. **measured** means wall-clock time on this machine. **arithmetic** means a formula and list prices. Nothing was deployed, and I did not run workerd.
- **Runtime measured:** `runtime/src` as of 2026-12-24 14:14 (last file change), sha256 `41daa2c04665`, uncommitted. It includes worker P1's journal, crash recovery and retries. It was unchanged at 14:55, after the last run.
- **Model:** 1 virtual CPU ms per op (about 1,000 ops/s per object), 2 ms per storage commit, five regions with 65–260 ms round trips. Client weights are us-east 35%, eu 30%, us-west and asia 15%, sa 5%, unless a table says otherwise. These costs are assumptions. Trust ratios and shapes more than absolute values.
- **Harness changes:** `src/world.ts` wraps the simulator to add partitions, duplicates, clock errors, slow regions and bandwidth. It also makes each region's router pay its own latency to the directory. The stock client always charges 2 ms, which hides bug B2.
- **The plain-object baseline** is a queue with the same CPU cost and network, but no storage commit, so it is slightly flattered.

Reproduce with `npm i && npm run all` (10–30 minutes), `npm test` (safety checks, pass) and `npm run bugs` (8 tests fail today, one per open bug).

## Summary

| Axis | Works well | Degrades | Breaks | Not applicable |
|---|---|---|---|---|
| 1. Op mix | ≤ 5% exclusive: ≥ 16k ops/s, 15× one object | 10–50%: about 1,100 / x ops/s | x above the hottest shard's share: splitting wins | 100% exclusive: same as one object |
| 2. Escrow | > 1% of stock left: 6 ms | last 1%: 132 ms, slower than exclusive | orders of 16: up to 16 of 480 units never sell | named items (seat 12A, a lock) |
| 3. Invariants | one bounded total | an exclusive op that reads merged data | uniqueness or balances coded as merges: up to 99% violated | rules across two objects |
| 4. Faults | lost or repeated messages, crash and restart | partition: seconds of stock stranded | leader's region cut: exclusive ops at 0% | loss of an object's storage |
| 5. Cost | 5–40 copies through a star | one record per op: about 600k records fit | 32 MiB of state; many idle objects | – |
| 6. Staleness | counters, feeds, "about N left" | p99 0.54 s behind at 50 ms gossip | read-your-writes, totals that never go down | – |
| 7. Thrash | demand that moves every 8 s or more | flips every 1–5 s: 11–32% slower than staying put | – | – |

## 1. Op mix: when does splitting win?

**Method (sim).** Highest rate with ≥ 99% success and p99 ≤ 400 ms, found by bisection to about 5%. The non-exclusive ops are 80% reads and 20% merges. "Split" is 8 plain objects by key, and the hot key's share of traffic varies.

| exclusive share x | elastic, ops/s | one object | split, uniform keys | split, 20% hot | split, 50% hot | split, 80% hot |
|---|---|---|---|---|---|---|
| 0–5% | ≥ 16,000 (cap of the sweep) | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 10% | 11,363 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 20% | 5,681 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 30% | 3,675 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 50% | 2,138 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 80% | 1,378 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |
| 100% | 1,136 | 1,057 | 7,600 | 3,404 | 1,879 | 1,281 |

![Ceiling by exclusive share](charts/1-op-mix.png)

### The "splitting wins at 30%" claim, settled

It is not a constant. **Splitting wins once the exclusive share of traffic is larger than the hottest shard's share of traffic.** An elastic object is limited by its leader, at about μ/x. A split object is limited by its hottest shard, at μ/h. So they cross at x = h.

| hot key | hottest of 8 shards (h) | split wins above x = (sim) |
|---|---|---|
| none (uniform) | 12.5% | 15% |
| 20% | 30% | 32% |
| 50% | 56% | 57% |
| 80% | 82.5% | 87% |

I also swept x on the original Rust prototype, whose results the claim was based on (**measured**, 5 repeats, speedup in CPU-normalized throughput, best N per system):

| x | 50% hot key: elastic / split | uniform keys: elastic / split |
|---|---|---|
| 5% | **7.9×** / 1.7× | 7.7× / **8.1×** |
| 20% | **4.0×** / 1.7× | 4.2× / **8.0×** |
| 30% | **2.9×** / 1.8× | 3.0× / **7.1×** |
| 50% | **1.8×** / 1.5× | 2.0× / **7.2×** |
| 60% | 1.8× / **2.1×** | 1.7× / **7.9×** |
| 80% | 1.1× / **1.8×** | 1.2× / **8.2×** |

- With the prototype's 50% hot key, the crossover is between 50% and 60%, as the rule predicts. **At 30%, elastic still wins 2.9× to 1.8×.** The old claim holds only when the hottest shard carries about 30% of the load.
- With uniform keys, splitting wins almost everywhere, so an object with many independent keys should be split first. Raw output is in `results/rust-sweep-*.md`. It came from a scratch copy of `experiments/elastic-prototype` with only the `MIXES` list changed (reads and merges share the rest equally), run with `throughput --hot 0.5|0.0 --ns 2,4,8 --m 60000 --reps 5` at load average 9–16.
- Splitting only works if no op needs two shards.

### Latency below capacity (sim, 500 ops/s from five regions)

| x | elastic p50 / p99 ms | plain p50 / p99 ms |
|---|---|---|
| 0% | 3.7 / 136 | 90 / 213 |
| 10% | 3.7 / 203 | 90 / 213 |
| 50% | 5.5 / 214 | 90 / 213 |
| 80% | 80 / 226 | 90 / 213 |
| 100% | 93 / 280 | 90 / 213 |

At x = 0 every read is local, yet p99 is 136 ms. That is the topology refresh (B2), not the design.

**Verdict:** worth it up to about 50% exclusive if one key is hot. If the keys are independent, split instead. At 100% exclusive it is only slower.

## 2. Escrow under scarcity

**Method (sim).** Regional copies are warmed up, then a sale runs. "Wrong sold out" means a buyer was refused, and someone who asked *after* that answer still got a unit.

**A 5,000-unit sale at 800 buys/s (3 seeds):**

| stock left | escrow p50 / p99 ms | exclusive p50 / p99 ms | escrow "wrong sold out" |
|---|---|---|---|
| > 10% | **5.7** / 196 | 94 / 223 | 0.1% |
| 10–1% | **5.7** / 151 | 94 / 225 | 0% |
| last 1% | 132 / 398 | **90** / 215 | **27%** |
| sold out | 26 / 646 | 95 / 224 | 0% |

![Escrow under scarcity](charts/2-escrow-scarcity.png)

**How small can the stock be (800 buys/s, 5 seeds)?**

| units | escrow p99, all buys | exclusive p99 | borrow and reclaim messages per unit |
|---|---|---|---|
| 1 | 204 ms | 224 ms | 61 |
| 5 | 275 ms | 224 ms | 12 |
| 100 | 322 ms | 224 ms | 0.7 |
| 5,000 | 426 ms | 224 ms | about 0 |

- With 1–20 units, escrow is an exclusive op with extra messages. It is still correct.
- **Borrow storms stay small.** Each copy has one borrow in flight and waits 100 ms after "exhausted".
- **Skewed demand is fine.** With all demand in asia and stock spread everywhere, p50 is 6.5 ms. If demand hops to another region every 0.5 s, p50 rises to 67 ms. At 1 s or slower it stays at 6–7 ms.

**Orders for several units (480 units, 200 orders/s for 10 s):**

| units per order | "wrong sold out" | units never sold, worst of 5 runs |
|---|---|---|
| 1 | 0.6% | 0 |
| 4 | 20% | 0 |
| 8 | 37% | 0 |
| 16 | 26% | **16** (bug B3) |

**Items that cannot be split** (seat 12A, a username, a lock) get nothing from escrow, because the tokens are interchangeable. A token also cannot be given back: the API has no refund or release, so holds and locks need exclusive ops.

**Verdict:** excellent while the stock is more than a few seconds of demand. For the last 1% it is slower than exclusive and sometimes says "sold out" too early.

## 3. Invariants escrow cannot express

**Method (sim).** Each rule is a small object in `src/a3-invariants.ts`, written once with a local check and once as an exclusive op. The traffic is hostile: two conflicting requests from two regions within 60 ms (10 seeds). The rates show that the rule *can* break, not how often it would in practice.

| rule | coded as | broken | p50 ms |
|---|---|---|---|
| one booking per user | escrow + local check | 1,966 / 2,000 | 5.6 |
| | exclusive | **0** / 2,000 | 106 |
| unique username | read, then merge | 1,992 / 2,000 | 9 |
| | exclusive | **0** / 2,000 | 106 |
| a child needs a live parent | merge add, exclusive delete | 1,199 / 2,000 | 5.5 |
| | both exclusive | **0** / 2,000 | 107 |
| every account ≥ 0 | merge + local check | 397 / 400 | 5.6 |
| | exclusive, all accounts in one object | **0** / 400 | 111 |

**An exclusive op that reads merged data** (closing a poll at 1,000 votes/s):

| op | votes acknowledged before the close but not counted | time |
|---|---|---|
| plain exclusive | 137 on average, 178 at worst, of 2,005 | 5 ms |
| declared `fresh` (new in the runtime) | **0** | 193 ms |

About 240–280 votes were still accepted after the close either way, because copies had not heard of it yet.

**A transfer between two objects** (1,000 transfers each):

| method | messages lost | money lost or duplicated | half-done state visible |
|---|---|---|---|
| debit, then credit | 2% | 19 transfers | 99.8% |
| the same, with ids and retries | 2% | **0** | 100% |

Retries make the money add up in the end. Between the two steps anyone can still see it missing. Hiding that needs a transaction, which the runtime does not have.

**Classification** (rows marked † are reasoned, not run):

| Needs | Rules |
|---|---|
| Nothing (merge) | counts, sets that only grow, highest value |
| Escrow | one total that must not go below zero: stock, quota, budget. The runtime allows **one pool per object**, so "every account ≥ 0" does not fit. |
| The leader (exclusive) | uniqueness, one per user, foreign keys, a transfer inside one object, locks † |
| The leader with `fresh` | "close when N are sold", anything that decides on a merged total |
| A transaction across objects | a transfer without a visible gap, "book flight *and* hotel" † |

**Verdict:** escrow covers exactly one kind of rule. A local check inside a merge or escrow op protects nothing. The runtime cannot warn you, so this is the easiest way to misuse the primitive.

## 4. Faults

**Method (sim).** Three seeds per row, ten for lost and repeated messages, one for clock errors.

**What a cut-off region strands.** Units already lent to a region stay there until it returns. There is no expiry.

| region's buys/s | units held: average | worst moment | in seconds of its demand |
|---|---|---|---|
| 10 | 11 | 49 | 1.1, worst 4.9 |
| 100 | 72 | 208 | 0.7, worst 2.1 |
| 500 | 352 | 994 | 0.7, worst 2.0 |

![Stranded units](charts/3-stranded-units.png)

- `escrow.horizonMs` is the control. At 250 ms the average drops to 0.3 s of demand at 100–500 buys/s, and at 4 s it rises to 2.1 s.
- If the region's own clients can still reach their copy, they sell its share in about 0.4 s. Then only 3–14% of their purchases in a 30 s cut succeed.
- If the clients are cut off too, the units were stranded for the whole rest of the cut (about 24 s). They all sold after it healed. No unit was sold twice.
- If calls to the cut region **hang** instead of failing, purchases everywhere stall, with a p99 of 25 s (B4).

**What still works during a 20 s partition:**

| cut region | reads and merges, all regions | exclusive, other regions | exclusive, cut region |
|---|---|---|---|
| asia | 100% | 100% | 0% |
| us-east (leader and directory) | 100% | **0%** | 100% |

There is no failover: if the leader's region is gone, exclusive ops wait for it. If the region the leader is *moving to* disappears mid-move, exclusive ops stop everywhere until it is back. After a 30 s cut the longest took 33 s and 30% failed.

**Lost and repeated messages:**

| fault | duplicate units | lost writes | wrong exclusive results |
|---|---|---|---|
| 1, 5, 10 or 20% of internal messages lost | 0 | 0 | 0 |
| 10% of `gossip`, `borrow`, `release` or `setTopology` repeated up to 2 s late | 0 | 0 | 0 |
| every `prepare`, `activate`, `init` or `retire` repeated up to 2 s late | 0 | 0 | 0 |

The runtime before P1's changes failed here: 82 units sold twice, and 2,265 and 641 lost writes (B9–B11).

**Crashes:**

| crash | back after | ops ok in the next 20 s | permanent damage |
|---|---|---|---|
| any one node | at once | 100% | none (copy and leader tested) |
| copy | 5 s | 80% in its region | none |
| leader | 5 s | 90% | none |
| directory | 5 s | 100% | none |
| copy | never | **24%** in its region (B13) | its share (15 units) and its unsent writes (2 merges, 2 sales) |
| leader | never | 51% | all exclusive ops, and all stock not yet lent out |

**Clock errors.** Safety does not depend on clocks. The reported staleness is wrong by the clock error: a copy 5 s slow reports 0 ms, and one 5 s fast syncs before every read (56 ms instead of 3.5 ms) (B5).

**One slow region** (sa, during a sell-out): the others' p99 barely moves (262 → 230–345 ms for the last 10% of stock). Their worst purchase takes about one round trip to the slow region: 2.2 s at 1 s each way, 10.4 s at 5 s each way.

**Verdict:** safe under everything I injected, short of losing storage. Availability is the limit: exclusive ops are only as available as one region.

## 5. Scale-out cost

**Copies against replication traffic** (sim for messages, arithmetic for dollars):

| copies | busy: RPC/month | cost | idle: RPC/month | full mesh would be |
|---|---|---|---|---|
| 5 | 104M | $16 | 12M | 1,037M |
| 40 | 829M | $124 | 96M | 80,870M |
| 200 | 4,141M | $621 | 481M | 2,063,232M |

![Gossip cost](charts/4-gossip-cost.png)

- The research figure of 1B RPC/month for 5 copies is right for a full mesh. The runtime's star needs a **tenth** of it.
- The leader's CPU is not the limit: 200 copies use 8% of it. Bytes are, because each gossip message grows with the number of copies: 0.33 KB at 5, 2.8 KB at 200.
- A busy sale pays little for this: 0.09 background RPCs per purchase at 500/s, but 0.56 at 50/s. Including storage rows, a million purchases cost $1.24 at 500/s, against $1.15 for a plain object (arithmetic).

**State size against moving the leader:**

| state | exclusive pause (sim) | background copy (sim, 100 MB/s) | encode + decode as 64-byte records (**measured**) |
|---|---|---|---|
| 1 KiB | 210 ms | 0.24 s | 0 ms |
| 1 MiB | 209 ms | 0.23 s | 10 ms |
| 8 MiB | 200 ms | 0.28 s | 90 ms |
| 32 MiB | 186 ms | 0.54 s | **508 ms** |
| 100 MiB | 213 ms | 1.27 s | **2,318 ms** |

- The pause does not depend on state size, as intended. But encoding does, and it blocks the object. The simulator charges nothing for it. The measured column is one run on a busy machine, and an earlier run was 2–3× slower, so read it as an order of magnitude.
- **Hard limit:** the state travels as one message, and [Workers RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/) allows 32 MiB. Above that no copy can start and the leader cannot move.

**Growing state.** An object that keeps one record per sale uses 56 bytes each, so it reaches 32 MiB at about **600,000 sales** (extrapolated from 50,000). The delta log stays bounded (at most 4,000 entries).

**Many idle objects** (sim for ticks, arithmetic for dollars):

| | ticks per idle minute | can hibernate | per month | 1M objects |
|---|---|---|---|---|
| plain Durable Object | 0 | yes | about $0 | about $0 |
| elastic object | **1,200** | **no** | **$4.74** | **$4.7M** |

The copies do go away, but the leader's timer never stops (B8). This is a fixable bug, not a property of the idea. Today it rules out one elastic object per user or per document.

**Verdict:** copies are cheap. Idle objects are not, and state above a few MiB is a bad fit.

## 6. Staleness: what readers see

**Method (sim).** Every read is compared with the exact list of writes acknowledged before it started. 500 ops/s, 30% merges, five regions.

| gossip interval | true staleness p50 / p99 / max ms | what the runtime reports, p50 / p99 |
|---|---|---|
| 10 ms | 270 / 467 / 528 | 108 / 295 |
| 50 ms (default) | 315 / 538 / 622 | 127 / 321 |
| 200 ms | 495 / 806 / 868 | 191 / 467 |
| 1,000 ms | 1,336 / 2,068 / 2,196 | 466 / 990 |

![Staleness](charts/5-staleness.png)

- At this rate every read misses something: 29 writes at the median.
- 98–99% of reads are older than they report, and `maxStalenessMs = 1000` did not hold at 1 s gossip (B6).
- Distance sets the floor. Gossiping five times as often (50 → 10 ms) gains only 13% at p99.

**What one user would notice (3 × 300 sessions):**

| | one copy per region | several copies per region |
|---|---|---|
| "I liked it, reloaded, and it was gone" (at once / after 0.5 s) | 0% / 0% | **76%** / 4% |
| "I saved it, reloaded, and saw the old value" (exclusive write; at once / 0.1 s / 0.5 s) | **96%** / 33% / 0% | 91% / 29% / 0.1% |
| the total went down on reload | 0% | **32%** |
| the total is lower from another region | 48% | 51% |

There are no session guarantees. A user's requests go to a random copy in the region, so the second copy that the autoscaler adds is also what breaks read-your-own-writes. Sticky routing per user, or a version token in the reply, would fix most of this.

**A hidden cost (B2):** a router that sees 1 read/s in asia waits for the directory on 75% of reads. Its p50 is 186 ms, although a copy next to it answers in 3.5 ms.

**Verdict:** fine for counters and feeds. Not for "did my change save?" without extra work.

## 7. Thrash

**Leader ping-pong (sim).** 50 exclusive ops/s from eu and asia in turn, for 2 minutes, with 1 MiB of state:

| flips every | moves per minute | mean ms, following | mean ms, staying in us-east | p99 following / staying |
|---|---|---|---|---|
| 1 s | 10 | 194 | **157** | 779 / 391 |
| 5 s | 10 | 206 | **155** | 876 / 383 |
| 6 s | 10 | **139** | 154 | 893 / 386 |
| 8 s | 7.5 | **97** | 153 | 861 / 381 |
| 30 s | 2 | **36** | 156 | 579 / 384 |

![Leader thrash](charts/6-leader-thrash.png)

- The 5 s cooldown caps the damage at about 10 moves a minute and 32% more latency. Moving pays off once demand stays put for 6 s or more. p99 is worse at every period up to 30 s.
- Each move pauses exclusive ops for about 400 ms (B7) and leaves a sealed Durable Object behind.

**Copies spawning and retiring.** Bursts of 20 reads/s for 1 s, every 8 s, make the runtime spawn and retire a copy each time: 7.5 spawns a minute. That ships 46 KB per client read with 1 MiB of state, or 395 KB with 8 MiB (every 10 s). Those clients gain nothing, with a p50 of 150 ms. A cheap attacker can cause this. Requiring demand to pay back the snapshot before spawning would stop it.

**Step load.** The autoscaler did not overshoot from 100 to 4,000 ops/s. A jump from 0 to 4,000 ops/s in one region lost 5.8% of ops during the first 3.6 s.

**Verdict:** bounded, not dangerous. The spawn rule should count state size.

## Decision guide

| Use | When | Examples |
|---|---|---|
| **a Worker** | no shared state, or only cached data | rendering, auth checks, API gateways |
| **a Durable Object** | one object gets under about 500 ops/s and its users are mostly in one region, **or** most ops need strict order, **or** you have many mostly idle objects, **or** users must see their own writes at once | chat room, document, cart, game session, lock |
| **Durable Objects split by key** | the state is many independent items and the hottest shard's share of traffic is below your exclusive share | per-user quotas, usernames, seat maps by section |
| **an elastic object** | *one* identity is hot, users are in several regions, exclusive ops are a minority, state is under a few MiB, and readers accept data about half a second old | ticket drop, like counter, live poll, flash-sale stock, global rate limit |
| **a database** | rules span several items or objects, you need queries or history, or state exceeds tens of MiB | bank transfers, bookings with foreign keys, orders, anything you must report on |

Three checks before choosing an elastic object:

1. **What is your exclusive share x?** The ceiling is about 1,100 / x ops/s. If x is above the share of traffic on your hottest shard, split instead.
2. **Is your rule a single total?** If it says "unique", "per user" or "exists", it needs the leader. If it links two objects, it needs a database.
3. **Can readers live with the past?** Plan for 0.5 s at p99, and for totals that sometimes go down.

A common shape is a mix: an elastic object sells the stock fast, and a database records the order.

## Not tested

- Real Cloudflare latency, commit times, eviction and bills. All dollar figures come from the list prices in `research/implementation.md`.
- Loss of a Durable Object's storage, overlapping partitions, and one-way partitions.
- More than 5 regions, or more than 16,000 ops/s on one object.
- Traffic with a real user mix. Hostile cases were chosen on purpose.
