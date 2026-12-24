# Distributed-scaling simulation: Durable Object vs. elastic, effect-classified objects

A discrete-event simulation (pure Python, `sim.py`) of one logical stateful object, or of 1,000 Zipf-skewed objects, served across 5 regions under five strategies. This is a **cost/latency model, not a measurement**. Every number below follows from the parameters in the Assumptions section. Use the results for the *shape* of the trade-offs and the rough crossover points. Do not quote them as absolute performance.

Reproduce: `python3 -m venv .venv && .venv/bin/pip install numpy matplotlib`, then `.venv/bin/python experiments.py <name>` (baseline, ceiling, skew, spike, shift, contsweep, gossip, lowload, multikey, xcost, spawnthr), then `.venv/bin/python plots.py`. Raw results are in `results/*.json` and charts in `charts/*.png`.

## Strategies

| | What it is | Reads | Commutative ops | Exclusive ops |
|---|---|---|---|---|
| **A** Durable Object | 1 single-threaded actor per key, home = first-access region (hot key pinned to us-east) | home | home | home |
| **B** Static shards | top-10 keys pre-split into K=8 actors at home (app-level) | fan out to all 8 shards | 1 random shard | shard 0 locks all shards (global invariant), 2 ms hold |
| **C** Elastic object | leader + per-region snapshot replicas, spawned/retired by per-region load (ctrl loop 250 ms, spawn at ≥50 ops/s/region) | local replica (bounded staleness) | absorbed at local replica, delta gossip every 50 ms | leader; leader **migrates** to the exclusive-op RTT centroid (25% gain, 5 s cooldown) |
| **D** Continuation migration | A's placement, but the request's continuation (default 4 KB) ships to the object's region, runs all its steps there, and ships the result back | at home, after one hop | same | same |
| **E** (my variant) | C + D for any leader-bound step with more steps after it + **opportunistic group commit** at the leader (all queued exclusive ops run as one batch; fixed cost paid once) | like C | like C | batched at leader |

## Assumptions (all in `sim.py: DEFAULT`)

- **Regions and RTT (ms):** use–usw 65, use–eu 75, use–ap 150, use–sa 115, usw–eu 140, usw–ap 105, usw–sa 175, eu–ap 210, eu–sa 190, ap–sa 260. Intra-region RTT is 2 ms. Jitter is +0–10%. Bandwidth is 100 MB/s per inter-region flow and 1 GB/s intra-region.
- **Client load weights:** use .35, usw .15, eu .30, ap .15, sa .05. Arrivals are Poisson, modulated by per-region on/off bursts (2.5× for a mean of 1 s, every ~10 s).
- **Keys:** 1,000 keys, Zipf s=1.1 (the hot key takes 17.9% of traffic). The default is 15k req/s, so the hot key sees about 2.7k req/s.
- **Workload:** every strategy sees the same workload stream (common random numbers).
- **CPU cost per op (ms):** read 0.2, commutative 0.3, exclusive 1.0. The exclusive cost is 0.3 logic plus 0.7 fixed per-op overhead (storage commit and dispatch), and only the fixed part can be amortized by batching. Edge-worker compute is 0.3 per step. Delta merge and apply cost 0.05 each. Serialization costs 0.05 + 0.01 per KB on each side.
- **Message sizes (bytes):** request 300, response 500, delta 128, heartbeat 48, full state snapshot 64 KB (sent on replica spawn and on leader migration).
- **Load shedding:** an actor rejects work when it has more than 1 s of queued work.
- **Ceiling definition:** the largest offered rate on one key, with Poisson arrivals and the default region mix, at which at least 99% of requests succeed and p99 is at most 400 ms. The rate grid is 250 → 64k/s, so each ceiling is resolved only to within one grid step (×1.33–1.5).
- **Cost proxy:** CPU-ms per request plus cross-region bytes per request. At $1.1e-5 per CPU-second and $0.02 per GB, cross-region bytes dominate for A.

## 1. Throughput ceiling per logical object (`ceiling`; chart `charts/ceiling.png`)

| mix (read/comm/excl) | A (DO) | B (8 shards) | C (elastic) | E (C+cont+batch) |
|---|---|---|---|---|
| R100 | 4,000 | 4,000 | ≥64,000 | ≥64,000 |
| R90/C10 | 4,000 | 4,000 | ≥64,000 | ≥64,000 |
| C100 | 3,000 | 24,000 | ≥64,000 | ≥64,000 |
| R10/C80/X10 | 2,000 | 2,000 | 8,000 | 24,000 |
| R80/C15/X5 (default) | 4,000 | 3,000 | 12,000 | 48,000 |
| R70/C10/X20 | 2,000 | 1,000 | 4,000 | 12,000 |
| R45/C5/X50 | 1,500 | 500 | 2,000 | 6,000 |
| X100 | 1,000 | 250 | 1,000 | 3,000 |

**How to read the table:**
- **C's ceiling is about 1,000 / x.** Here x is the exclusive fraction and 1,000 is the leader's exclusive capacity in ops/s. Reads and commutative ops scale out horizontally until replica caps are hit (32 per region, never reached).
- **E's ceiling is about 3,300 / x**, because batching collapses each exclusive op to its 0.3 ms logic cost. Mean batch size near saturation was 340–570.
- **B helps only for commutative-only traffic**, where it reaches about 8× A. Reads fan out to all K shards, so every shard does the full read load. A global-invariant exclusive op must lock every shard, so B is *worse* than A once x ≥ 5%.
- **Cross-region bytes per op at the ceiling:** C/E use 20 B on R100 versus 517 B for A, because reads stay in-region. CPU per op is the same as A, or lower for E.

**Exclusive-cost sensitivity** (`xcost`, X100 mix; read as fixed / logic share of the 1 ms exclusive op):

| fixed / logic (ms) | 0.9 / 0.1 | 0.7 / 0.3 | 0.4 / 0.6 | 0.1 / 0.9 |
|---|---|---|---|---|
| A ceiling | 1,000 | 1,000 | 1,000 | 1,000 |
| E ceiling | 8,000 | 3,000 | 1,500 | 1,000 |

The headroom from group commit is exactly the share of per-op cost that is amortizable overhead. When an exclusive op is mostly real logic, **nothing in this design space helps** a single key.

## 2. Baseline: 1,000 keys, bursty, default mix (`baseline`, 30 s)

Hot key (≈2.7k req/s average, bursts up to about 2.5×); latency in ms, written p50 / p99:

| | use | usw | eu | ap | sa | ok | CPU ms/req | x-region B/req | read staleness p50 / p99 |
|---|---|---|---|---|---|---|---|---|---|
| A | 3 / 564 | 70 / 628 | 81 / 645 | 160 / 717 | 123 / 680 | 100% | 0.55 | 560 | 0 |
| B | 356 / 1003 | 367 / 1069 | 433 / 1080 | 457 / 1159 | 484 / 1122 | 97.5% | 1.13 | 1,487 | 0 |
| C | 3 / 3 | 3 / 71 | 3 / 82 | 3 / 161 | 3 / 124 | 100% | 0.56 | 324 | 56 / 125 |
| D | 3 / 564 | 72 / 631 | 84 / 648 | 162 / 719 | 125 / 682 | 100% | 0.76 | 3,222 | 0 |
| E | 3 / 3 | 3 / 71 | 3 / 81 | 3 / 161 | 3 / 124 | 100% | 0.56 | 324 | 56 / 125 |

- **A's hot-key p99 is around 560–720 ms.** That is burst queueing at roughly 70% mean utilization; no requests were shed in this run.
- **C/E p99 equals one RTT to the leader.** It comes from the 5% exclusive ops; everything else is served at 3 ms.
- **Across all keys, C/E p99 matches A (about 229 ms).** Cold keys never cross the replica spawn threshold, so they behave exactly like a DO.

## 3. Skew sweep (`skew`; chart `charts/skew.png`)

Hottest-key p99 in ms; ok% is shown where it was below 100. Total load is 15k req/s; "hot share" is the hottest key's fraction of traffic.

| Zipf s (hot share) | 0.6 (2.7%) | 0.8 (6.5%) | 1.0 (13%) | 1.1 (18%) | 1.2 (23%) | 1.4 (34%) |
|---|---|---|---|---|---|---|
| A | 163 | 163 | 163 | 166 | 606 | 1,162 (69% ok) |
| B | 165 | 165 | 182 | 625 | 1,160 (84% ok) | 1,163 (38% ok) |
| C | 125 | 83 | 83 | 83 | 83 | 83 |
| D | 165 | 165 | 165 | 169 | 609 | 1,165 (69% ok) |
| E | 125 | 85 | 85 | 85 | 85 | 85 |

**Crossover:** A degrades once the hot key passes about 3k req/s, or about 50–70% mean utilization with 2.5× bursts. It collapses at about 5k req/s. C and E are flat across the whole sweep.

## 4. Hot-key spike (`spike`; chart `charts/spike.png`)

Key #300 is cold, so B did not pre-shard it. It spikes from about 0 to 8k req/s between t = 8 s and 18 s.

- **A, B and D:** 54% success during the spike, p50 1,068 ms (the shed queue is full).
- **C:** 5 replicas (one per region) were live within 500 ms. 100% success; p50 2.6 ms; p99 390 ms in the first 2 s and 294 ms over the whole spike.
- **E:** the same replica response, with p99 245 ms.
- **Recovery:** A took about 1 s after the spike to drain its queue.
- **Why static sharding fails here:** it only helps keys you predicted.

## 5. Region shift, US → EU (`shift`; chart `charts/shift.png`; mix R60/C20/X20, 8k req/s)

Load moved from 35% to 10% in us-east and from 30% to 65% in EU between t = 10 s and 15 s.

- **C and E:** the leader migrated us-east → EU at t = 16.0 s. The migration window took 41 ms, a single migration, with no flapping.
- **EU exclusive-op latency:** for A it was 80 ms before the shift and 81 ms after. For C it went from 80 ms to **3 ms**.
- **Global exclusive-op median after the shift:** 81 ms for A versus 4 ms for C.
- **The cost:** after the move, exclusive p99 rose slightly (A 215 → C 228 ms), because ap and usw are now farther from the leader. The centroid optimizes the weighted mean, not the tail.
- **B** at 20% exclusive ran at 78–91% success throughout, because the shard-0 lock saturates.

## 6. Continuation migration (`contsweep`; chart `charts/continuation.png`)

Each request makes k sequential calls to one object. The mix is R60/C10/X30 and the object-op rate is held constant. Exclusive-request p50 / p99 in ms:

| k | A (RPC per step) | C | D 1 KB | D 1 MB | E 1 KB |
|---|---|---|---|---|---|
| 1 | 79 / 228 | 79 / 227 | 81 / 230 | 112 / 261 | 81 / 228 |
| 2 | 159 / 455 | 158 / 452 | 85 / 235 | 116 / 267 | 84 / 234 |
| 4 | 320 / 1082 | 318 / 899 | 92 / 279 | 123 / 308 | 91 / 240 |
| 8 | 638 / 1790 | 637 / 1788 | 105 / 254 | 136 / 285 | 104 / 252 |

- **Rule of thumb:** with D, latency is about 1 RTT + k × (intra-region RTT + service), instead of k × RTT.
- **At k = 1 continuation migration is slightly worse:** +2 ms and +0.16 ms CPU per request.
- **A 1 MB continuation costs about 30 ms and 15 CPU-ms per request**, and still wins from k = 2.
- **Break-even size** is roughly where S/bw + 2·ser(S) ≈ (k − 1)·RTT, which is about **2–3 MB per hop at k = 2** under these bandwidth and serialization costs.
- **Bytes:** D uses 1 KB of cross-region traffic per request versus A's 2–4 KB at k ≥ 4, so it saves bytes as well as latency.
- **Multi-object requests** (`multikey`, 2 objects in different regions, k = 4 each): A p50 888 ms, D 218 ms, E **95 ms**. A and D were also overloaded on the hot key (96% ok), while E stayed at 100% ok with p99 304 ms.

## 7. Staleness vs. gossip interval (`gossip`, C, hot key)

| G (ms) | 10 | 25 | 50 | 100 | 250 | 1000 |
|---|---|---|---|---|---|---|
| read snapshot age p50 / p99 (ms) | 42 / 89 | 47 / 103 | 57 / 125 | 84 / 172 | 159 / 312 | 510 / 1035 |
| commutative-delta visibility at leader, p50 (ms) | 42 | 48 | 59 | 83 | 159 | 530 |
| CPU ms/req | 0.566 | 0.561 | 0.558 | 0.556 | 0.555 | 0.554 |

- **The staleness floor is the one-way leader→replica latency;** p99 ≈ G + the largest one-way latency.
- **Gossip is cheap.** Deltas are O(1) (counter-like), so even G = 10 ms adds only 2% CPU. With large or non-collapsible deltas this would not hold.

## 8. When is a plain DO fine? (`lowload`, `spawnthr`)

- **Clients co-located with the object:** A, C and E are identical (p50 2.5 ms, p99 3.3 ms, same CPU). An elastic runtime should simply *be* a DO here, and it is.
- **Global clients at low rate (200 req/s total):** C equals A, because no region crosses the 50 ops/s spawn threshold.
  - Lowering the threshold to 2 ops/s gives every region 3 ms p50, but costs **20 KB of cross-region traffic per request (40× A) and 1.5× the CPU**. That is snapshot churn from spawning and retiring replicas.
  - A threshold of about 10 ops/s per region was the sweet spot: same bytes as A, and local reads in the busiest regions.
- **Break-even:** replicating a 64 KB object pays off at roughly ≥10 reads/s per region. The break-even scales with state size.

## Crossover summary

1. **A plain DO is fine** when the key's peak load (bursts included) stays under about 50% of 1/(per-op cost). In this model that is about 2–3k ops/s for read-heavy traffic and about 500/s exclusive-only. It also requires that clients are near home, or that one RTT per call is acceptable, *and* that requests make about one call each. Under those conditions C/D/E buy nothing; they cost the same as A, except that D adds serialization and bytes.
2. **C wins** whenever reads and commutative ops dominate a hot key. The ceiling is about 1/(x · exclusive cost), versus 1/(average cost) for A: 3× at x = 20% and more than 16× at x ≤ 10%. It also delivers in-region latency for remote readers, in exchange for about 125 ms p99 staleness at G = 50 ms. Leader migration is worth having when the exclusive-op centroid moves (EU exclusive latency 81 → 3 ms).
3. **D wins** when a request makes k ≥ 2 dependent calls to a remote object, *regardless of load*. It loses slightly at k = 1. It is the only strategy that fixes chatty transactions, and it composes with C (that is E).
4. **Nothing helps** on an exclusive-heavy hot key once the exclusive rate exceeds about 1/(exclusive logic cost) on one key: about 1k/s here, or 3k/s if 70% of the cost is batchable. Leader placement only fixes latency. Going past that requires changing the semantics (escrow or bounded counters, splitting the invariant, or reclassifying ops as commutative).
5. **Static sharding (B)** is a niche tool. It is only good for write-only commutative counters and is harmful with reads or global invariants. The elastic object subsumes it.

## Policy pitfalls the simulator surfaced (and that I fixed)

- **The placement centroid must count exclusive ops only.** In my first version, forwarded reads from replica-less regions also counted. At s = 0.6 the hot key's leader then migrated to **sa**, chasing 20 reads/s from the farthest region, which made everyone else's exclusive ops slower (p99 191 → 125 ms after the fix). Reads from a replica-less region should trigger a replica, not leader migration.
- **Replica demand must be attributed to the request's origin region**, not to where the continuation currently sits. Otherwise, once a continuation hops, its later steps are counted at the leader, and remote regions never get replicas.
- **Ship a continuation only when at least 2 dependent steps remain.** At k = 1, a plain RPC is cheaper; continuation shipping cost 5× the bytes.

## Caveats on model fidelity

- **CPU costs are invented but plausible.** A 1 ms exclusive op matches the "~1k req/s per DO" folklore. Real DOs already coalesce storage writes behind the output gate, so A's exclusive cost may be pessimistic, which would shrink E's batching advantage. The `xcost` table brackets this.
- **No failures, partitions or replica crashes are modeled.** Commutative ops acknowledged at a replica are *not durable* until gossiped (≤50 ms + one-way latency). A real system must either accept that loss window or replicate the delta synchronously within the region, which adds about 2 ms.
- **The "commutative" class is assumed to truly commute with exclusive ops.** The leader decides exclusive ops on state that lacks up to about 60 ms (p50) of unmerged deltas. That is fine for likes, counters, sets and CRDTs. It is wrong if an exclusive op's invariant depends on those deltas, such as inventory decrements arriving as "commutative" ops.
- **Migration is modeled as a single 41 ms pause** (state transfer plus RTT/2), with in-flight requests forwarded. Real migrations need fencing and epochs, and in-flight requests pay an extra hop. Flapping guards (25% gain, 5 s cooldown) were never stress-tested against oscillating load.
- **Replicas cost only their message CPU.** Memory and isolate residency are not charged. Spawn time is 5 ms plus state transfer, which assumes warm Wasm instantiation.
- **Network:** fixed RTTs with small jitter, no congestion, no packet loss, and infinite capacity outside actors. Queueing happens only at single-threaded actors.
- **Python DES, single seed per configuration, short runs (6–40 s).** Tail percentiles are from 10³–10⁵ samples; treat p99 differences under about 10% as noise. The spike chart's p99 outside the spike window comes from very few samples of a cold key.
- **Ceilings are grid-resolved** (×1.33–1.5 steps), with ≥64k meaning the sweep cap was reached, not true unboundedness.
