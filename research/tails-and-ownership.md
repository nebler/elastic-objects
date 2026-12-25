# Who should hold the last ticket?

**Try recalling scarce stock before requests start to block.** This has a direct precedent. Çetintemel and colleagues tested both a switch to one primary and demand-weighted lending between peers. They found different winners under balanced and skewed demand. The closest modern experiment, Samya, also found a cost to moving only enough to unblock the current request.

**For cold objects, first cut the time spent awake.** The current leader already runs alone. For named seats, start with one owner per row and route writes there. Move a row only when several future operations are likely to benefit. One buyer trying to hold the last seat gives little reason to move anything.

## What needs explaining

These are [existing benchmark results](../plan/benchmark.md), simulated with injected delays and modelled CPU and storage. The times are admission p99, the delay at the 99th percentile. Prices are modelled per million requests.

| Workload | Tuned or shipped runtime | Control | What to separate |
|---|---|---|---|
| Azure replay, budget covers 70% of demand | Tuned 856 ms, 98.0% of money served | Central 217 ms, 97.8% served | Gathering scattered units, waiting for refunds, confirming a refusal |
| BurstGPT replay, ample budget | Tuned 1,109 ms | Durable leases with strict fallback 8 ms | Leases knew the mean rate. The runtime estimated it. The replay exceeded its nominal rate. |
| 200 budgets, one request per minute each | Shipped $5.53, tuned $54.28 | Central $2.31 | Shipped stays awake about a second after a lone call. Tuned can start a copy for it. |

The whole run and its final stretch give different results. In the **last 1% of money** the tuned p99 was 1,008 ms against 224 ms centrally. No timing breakdown establishes how much was recall. A fast refusal can improve p99 simply by dropping useful work. Report the money served and false refusals alongside latency.

The [copy](../runtime/src/core/copy.ts) already combines waiting requests, sizes a refill from recent demand and starts it before empty. It can first wait for gossip about a refund. The [leader](../runtime/src/core/leader.ts) already shares concurrent release requests to the same holder and pool. It asks holders in parallel, first for half and then for all, and can finish a round early. A short borrow can still lead to forwarding the operation and gathering again. Even a speculative borrow with no waiting caller can trigger a gather when the pool is empty. Instrument these paths separately.

**How to read the evidence.** Each entry gives the mechanism, the authors' evidence and a proposed experiment. I checked relevant sections of the linked papers or documents, including results where available. I label abstract-only evidence and inaccessible originals. Measurements are those of the authors on the named workloads. A design or an API specification supplies no performance result unless stated. I ran no new benchmarks.

## Shares, refills and the last units

### [Partitioning vs. Replication for Token-Based Commodity Distribution](https://api.drum.lib.umd.edu/server/api/core/bitstreams/fe4931de-6b53-41f8-bcde-156a4ccde37d/content) · Çetintemel et al., §§3–6

SMART uses knowledge of other servers to find tokens. SHARE/PREFETCH periodically divides a pair's combined stock in proportion to their request rates. PRIMARY calls all tokens back below a threshold, forwards requests to the primary and redistributes if stock recovers.

**Simulated.** Ten runs per setting used Internet message traces, synthetic single-commodity orders and occasional returns. Defaults included 10 servers, 200 commodities and a callback at 20 tokens. Under balanced load, PRIMARY and SHARE/PREFETCH led, with somewhat faster responses for PRIMARY. Sharing and prefetching did well under skew. The replication baseline had the best response time with two servers but fewer commits. These were response-time and commit comparisons, not a p99 study.

**Try** both policies and a combination. Sweep the threshold in seconds of gross reservations as well as units. Frequent large refunds here could cause repeated switches. Use a higher threshold to reopen than to recall.

### [The Escrow Transactional Method](https://cs.umb.edu/~poneil/EscrowTM.pdf) · O’Neil

A transaction reserves part of an aggregate before its outcome is known. The database tracks the range of possible values if pending updates commit or abort. Another update can proceed when all those outcomes respect the bounds.

**Evidence.** Design and worked examples of concurrent quantity updates and recovery. I found no measured distributed workload or refill comparison. **Try** logging the difference between reserved and finally spent units. Never admit against a predicted refund.

### [Semantics Based Transaction Management Techniques for Replicated Data](https://sigmodrecord.org/publications/sigmodRecord/8806/Vol17No3/971701.50215.pdf) · Kumar and Stonebraker, §4

Classify transactions by which effects commute. Divide the permissible change among sites and execute eligible decrements against local escrow. If a decrement exceeds that allowance, borrow enough from other sites to cover it.

**Modelled.** With equal shares and withdrawals uniform across the available range, their message analysis needs about half the sites on average. The saving over majority access disappears in that example. **Try** plotting requested amount divided by free stock against the number of holders contacted. A large final order can dominate even under smooth traffic.

### [Analysis of Borrowing Policies for Escrow Transactions](https://pure.psu.edu/en/publications/analysis-of-borrowing-policies-for-escrow-transactions-in-a-repli/) · Kumar

A failed transaction can rerun in a special mode. The paper also treats recovery. The [later comparison, §7](https://api.drum.lib.umd.edu/server/api/core/bitstreams/fe4931de-6b53-41f8-bcde-156a4ccde37d/content) describes the four choices as random or fixed lender order, each with exact borrowing or equalizing the two balances.

**Abstract only for the original.** I could read the indexed abstract but could not open the full paper. It reports a simulation comparing policies. I could not verify the workload, winning policy or margin. **Try** these four controls before crediting a more complex predictor.

### [The Demarcation Protocol](https://www.cs.cornell.edu/courses/cs734/2000FA/cached%20papers/bg94a.pdf) · Barbará and Garcia-Molina, §§4–6

Replace a shared inequality with local limits whose combination implies it. A donor tightens its own limit before the recipient relaxes its limit. A policy decides when to renegotiate and how to divide slack, for instance by equalizing the margins.

**Modelled.** In the two-node, conflict-free scenario in Table 2, the two cost settings gave 83% and 25% more throughput than two-phase commit. No limit changes occurred in that scenario. **Try** charging separately for each change of limits. A steady-state advantage says little about sell-out.

### [Bounded counters on Riak](https://asc.di.fct.unl.pt/~nmp/pubs/tr-corr-1-2015.pdf) · Balegas et al., Figs. 8–9

A replica computes its rights from cumulative increments, decrements and pairwise transfers. Below a threshold it asks richer peers for half the difference, with each donor giving at most half its rights in the background. A foreground miss can request rights synchronously or fail.

**Measured.** Five clients decremented a server-side counter from 6,000. Latency spikes clustered near depletion. Once all known rights were gone, failures were local and fast. Only the weak baseline broke the bound in the separate varying-client test. **Try** richer peers first. Their local negative answer is weaker than [our contract](../runtime/CONTRACT.md) when a possible holder is silent.

### [Indigo, Putting Consistency Back into Eventual Consistency](https://www.dpss.inesc-id.pt/~rodrigo/indigo_eurosys15.pdf) · Balegas et al., §7

Analyze which operations could jointly violate an invariant. Reserve numeric rights or permission to perform or forbid an operation. Compatible reservations can stay local across calls, while conflicting ones require cancellation or transfer.

**Measured.** On EC2, incrementing counters for 1,000 ads with caps set too high to reach approached causal consistency in throughput and latency. Removing a tournament had high worst-case latency when other sites had to cancel rights still in use. **Try** measuring revocation under active use separately from idle recall. In the separate exhaustion run (Fig. 5c), rights started in one datacenter. US West saw slow initial acquisitions, then fast operations after bulk transfers and fast local failures once it believed no donor remained.

### [MDCC, Multi-Data Center Consistency](https://perso.telecom-paristech.fr/kuznetso/INF346-2015/papers/mdcc.pdf) · Kraska et al., §§3.4 and 5.3

A commutative update proposes a delta to a fast quorum. Each voter checks pending outcomes against a tighter local limit that accounts for different quorum membership. Conflicting decisions can require additional rounds to resolve.

**Measured.** In the microbenchmark with 90% of accesses aimed at a hot subset, the master-based Multi configuration beat both fast configurations when the subset shrank to 2% of items. That percentage describes contention, not remaining stock. **Try** a master path when collisions rise. Quorum demarcation still talks to remote voters.

### [Warranties for Faster Strong Consistency](https://www.usenix.org/system/files/conference/nsdi14/nsdi14-paper-liu_jed.pdf) · Liu et al., Table 2

A server promises a predicate stays true until a deadline. Clients can reuse that fact across transactions. A writer that would invalidate it must wait for the promise to end.

**Measured.** On the course-management workload with three stores, Fabric delivered 4,090 transactions/s and 311 ms latency. With warranties it delivered 5,886/s and 35 ms. **Try** caching facts that rarely change. A promise that a seat is free can delay the very sale it attracts. A fact shared by many readers grants no right to spend.

### [The Homeostasis Protocol](https://www.cs.cornell.edu/~jnfoster/papers/homeostasis.pdf) · Roy et al., Figs. 10–16

Analyze which changes could alter a transaction's observable behavior. Agree on a predicate called a treaty and split it into local conditions. When a local condition fails, synchronize and negotiate again.

**Measured with simulated network delays.** In the decrement-or-refill microbenchmark on 10,000 stock items, replicas shared one EC2 machine. The authors report 100–1,000× the throughput of their two-phase commit baseline across round-trip settings. Rare renegotiations still appeared in the tail. **Try** measuring the fraction of calls crossing a limit and the delay conditional on crossing. A p99 can jump when that fraction crosses 1%.

### [Samya](https://cs.uwaterloo.ca/~smaiyya/assets/papers/Samya.pdf) · Maiyya et al., Table 6 and Figs. 13–17

A site spends local VM tokens and predicts demand when its balance reaches 20% of its previous grant in the experiment. A predicted rise can trigger redistribution before a miss. One variant rebalances at least a majority of sites, while another proceeds once it has enough replies to satisfy demand.

**Measured on a transformed trace.** Five Google Cloud regions replayed roughly 820,000 acquisitions and releases for one VM limit. The researchers compressed a single Azure region's trace by 60× and shifted it across time zones. Commit p99 was 65.1 ms for majority redistribution, 97.3 ms for the greedy variant and 213.9 ms for reactive escrow. Taking just enough often led to another redistribution. The authors report about 1.4× better performance with prediction in a separate comparison. Their periodic trace favored prediction.

**Try** a recent-peak estimate before a trained predictor. Compare greedy acquisition with rebalancing several sites once. Include simultaneous peaks and a surprise burst after silence.

### [Hamband, RDMA Replicated Data Types](https://mohsenlesani.github.io/companion/pldi22/PLDI22.pdf) · PLDI 2022

The implementation groups methods according to conflicts. Conflict-free methods can use direct remote memory writes or broadcast. Conflicting groups use ordered replication.

**Measured.** Across five conflict-free data types including a counter, sets and a shopping cart, average throughput was 17.7× that of message-passing CRDTs on the authors' RDMA setup. This did not measure scarce escrow or wide-area lending. **Try** keeping independent groups off the same queue. Do not import the hardware speedup into this simulator.

## What operators actually grant

A **rate limit** permits new work as time passes. A **balance** grows only through authorized credits. A **hold** blocks use until one final decision. A system can enforce a rate well and still be unsuitable for the last dollar.

### [3GPP TS 32.299, Release 18](https://www.etsi.org/deliver/etsi_ts/132200_132299/132299/18.00.00_60/ts_132299v180000p.pdf) and [Diameter Credit-Control, RFC 8506 §5.6](https://www.rfc-editor.org/rfc/rfc8506.html)

A charging client requests units, meters use against the grant and reports usage as it requests more. A time or volume threshold triggers reauthorization early, with service continuing only up to the original grant while waiting. A final-unit indication tells the client what to do when those units run out, such as terminate service, redirect or restrict access.

**Specification.** See TS 32.299 §§7.2.229 and 7.2.243 for thresholds. Neither standard supplies a measured grant size or p99. **Try** a final-grant flag that suppresses speculative refill and routes the next short order to the leader. A final grant for one session cannot establish global exhaustion. A model call can use incremental grants only if the provider can actually stop at the authorized boundary.

### [Oracle Communications ECE, Managing Reservations for Online Sessions](https://docs.oracle.com/en/industries/communications/billing-revenue/15.2/charging/managing-reservations-online-sessions1.html)

Rules choose a grant for the service and event. The response can separately specify an idle holding time, a volume threshold and a validity period. The server can trigger reauthorization to refresh its view of outstanding reservations.

**Product documentation.** No measured service workload or signaling reduction given. **Try** a separate idle-return rule for each quantity. Expiry can prompt reconciliation. It cannot certify what a disconnected copy already spent.

### [Huang et al., A Dynamic Reservation Scheme in Online Charging System for Family Shared Plan](https://people.cs.nycu.edu.tw/~jmliang/C14.%20%28WCNC%2715%29.pdf)

The charging system estimates initial grants from past usage. The serving network periodically reports consumption and remaining allowance. The algorithm adjusts reservations across sessions drawing from one family plan.

**Simulated.** Under unpredictable usage the paper reports at least 22% fewer signaling messages than fixed grants. The metric includes reports as well as reservation rounds. **Try** counting all background messages when comparing policies. A reduction in foreground borrows alone can hide a cost increase.

### [Google/YouTube Doorman design](https://github.com/youtube/doorman/blob/master/doc/design.md) and [allocation algorithms](https://github.com/youtube/doorman/blob/master/doc/algorithms.md)

Clients report desired capacity and existing leases, then renew before expiry. Servers can delegate capacity through a hierarchy and account for outstanding grants. Proportional sharing gives a base entitlement and distributes spare capacity by unmet demand.

**Design.** The server sizing example gives a target. I found no measured workload in the design. **Try** a small floor for active regions and a shared reserve for bursts. Doorman's disconnected fallback capacity would create unbacked spending if copied literally.

### [Envoy Rate Limit Quota Service](https://www.envoyproxy.io/docs/envoy/v1.38.8/api-v3/service/rate_limit_quota/v3/rlqs.proto) and [filter behavior](https://www.envoyproxy.io/docs/envoy/v1.38.8/api-v3/extensions/filters/http/rate_limit_quota/v3/rate_limit_quota.proto)

A proxy groups traffic into buckets and reports usage over a stream. The service pushes bucket assignments with lifetimes, and the proxy enforces them locally. The filter has separate behavior for missing and expired assignments.

**Protocol and configuration.** No benchmark in these versioned references. The default before the first assignment is to allow all requests. **Try** separating cold start, stale grant and confirmed depletion in telemetry. Without an assignment, grant no new spending authority.

### [Microsoft Azure Architecture Center, Rate Limiting Pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/rate-limiting-pattern)

Split a service's rate into partitions. A worker leases blobs representing partitions and can use each partition's capacity during the lease. A small permanent allocation per worker can reduce trips to obtain shared capacity.

**Design example.** The request rates and lease durations illustrate a pattern. They are not measurements of Azure's gateway. **Try** fixed chunks plus a shared overflow pool as a control. Only returned unspent units can replenish a finite pool.

### [YDB rate limiter API](https://raw.githubusercontent.com/ydb-platform/ydb/main/ydb/public/api/protos/ydb_rate_limiter.proto)

YDB sizes the local bucket as a multiple of the maximum rate. Prefetch starts below a fraction of that size. A negative size coefficient disables prefetch when many local buckets could create a burst.

**Configuration.** YDB's root defaults specify 0.2 seconds of rate and a 75% remaining watermark. I found no measured workload in the protocol. **Try** varying grant size and remaining fraction independently while holding the combined regional reserve fixed. The defaults do not establish an optimum for wide-area links.

### [YTsaurus Flow distributed throttler](https://ytsaurus.tech/docs/en/flow/concepts/distributed_throttler)

Workers can prefetch chunks from a controller's token bucket and spend them locally. The controller can cap each grant and consider class weights and request age. A separate adaptive mode uses heartbeats with cumulative admissions to allocate rates to active partitions.

**Configuration.** No measured comparison of the two modes in the guide. **Try** a grant cap and oldest-waiter priority when regional demand spikes together. Compare waiting time by region as well as overall throughput.

### [Google Service Control quota protocol](https://raw.githubusercontent.com/googleapis/googleapis/master/google/api/servicecontrol/v1/quota_controller.proto)

A caller submits a quota operation with an identity and requested amounts. The allocation mode can require all requested quota or allow a partial grant. For allocation quotas spanning groups, best effort takes the smallest amount available across the groups.

**API definition.** No measured workload or evidence of internal cache placement. **Try** accepting partial prefetch separately from an all-or-nothing purchase. A partial reserve must never make a partially paid order visible.

### [LINE, High-throughput distributed rate limiter](https://engineering.linecorp.com/en/blog/high-throughput-distributed-rate-limiter/)

API consumers learn the provider's limit and consumer count from configuration. Each instance enforces a portion locally. Configuration changes redistribute capacity as the fleet changes.

**Measured by LINE.** Load tests used 96 consumer instances with configured limits from 10 to 2 million requests/s. The report does not establish sustained throughput at the highest setting. **Try** this as a fixed-rate control with uneven traffic. Configuration by itself cannot revoke old entitlements atomically.

### [Stripe, Scaling your API with rate limiters](https://stripe.com/blog/rate-limiters)

A central Redis bucket meters requests. Separate controls bound concurrency and protect critical operations during overload. Errors in the limiter can allow requests through to keep the API available.

**Practice report.** No measured lease comparison. **Try** separately bounding queued calls to protect the leader. Keep financial admission closed on an unknown balance.

### [Uber, Rate Limiting System](https://www.uber.com/us/en/blog/ubers-rate-limiting-system/)

The service mesh tracks demand and enforces limits near traffic. The system distributes decisions about how much traffic to shed. Proxies probabilistically reject excess requests.

**Production observation.** Uber reports one service weathering a surge from 22,000 to 367,000 requests/s without degradation. **Try** shedding excess work before a saturated leader accepts it. This evidence concerns service protection. Neither Uber nor Stripe describes transferable finite credits in these posts.

## One copy until another earns its keep

### [Competitive Dynamic Data Replication, CDDR](https://www.cs.uic.edu/~wolfson/mobile_ps/ICDE93_DYNAMIC_REPLICA.pdf)

Start with the primary alone. For each site count local reads saved against remote writes that would have to be propagated. Add or drop a replica after enough evidence accumulates, and choose a successor if the primary leaves.

**Theoretical.** For one-copy serializable schedules without blind writes, the paper bounds communication cost by 2k times optimum for its sensitivity parameter k. No measured latency workload. **Try** a per-region score of saved trips minus propagation and activation costs. This bound does not cover our merge writes, durability costs or asymmetric links.

### [Orleans grain placement](https://learn.microsoft.com/en-us/dotnet/orleans/grains/grain-placement) and [the actor locality study](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/06/eurosys16loca_camera_ready-1.pdf)

Placement chooses a server when a grain activates. Experimental repartitioning uses traffic between grains to find calls that can stay on one server. Servers negotiate moving whole activations in pairs.

**Measured in the research prototype.** The Halo Presence benchmark reports a p99 reduction from 736 to 256 ms with actor partitioning. The current docs give no equivalent result for the shipping feature. **Try** moving a single leader when calls cluster in one place. Count useful calls by origin, so refill traffic cannot pull it around.

### [Akka Cluster Sharding](https://doc.akka.io/docs/akka/current/typed/cluster-sharding.html)

An entity ID maps to a shard. The default strategy favors nodes with the fewest shards and can limit moves per round. Idle entities can passivate and later reactivate when another message arrives.

**Documentation.** No comparative workload in this guide. **Try** a strict movement budget and immediate sleep for an idle lone leader with no obligations. Rebalancing many shards cannot parallelize one contested seat.

### [Slicer](https://www.usenix.org/system/files/conference/osdi16/osdi16-adya.pdf) · Adya et al., Fig. 9

A controller assigns key ranges to workers while clients route from cached assignments. It can assign a hot range to extra workers when the application supports concurrent service, as with append-based aggregation. It limits movement per adjustment and suppresses CPU balancing when even the busiest worker has low utilization.

**Production measurements against a model.** For the median production job the hottest task had 63% less load than under modelled static placement. **Try** charging a movement budget against actual bytes transferred. Use a router hint to find a candidate and check authority at the destination.

### [Meta Shard Manager](https://engineering.fb.com/2020/08/24/production-engineering/scaling-services-with-shard-manager/) · [SOSP paper, Fig. 23](https://www.academia.edu/85384695/Shard_Manager)

Applications declare shard replicas, placement constraints and load goals. An allocator computes assignments and the system drives transitions between them. Availability and movement costs constrain the balancing work.

**Measured.** In a production ZippyDB deployment of about 12,000 machines, p99 CPU utilization stayed below 80% as load and placements changed through the day. I read the paper through a mirror because the publisher PDF did not open. **Try** limiting concurrent moves and reserving headroom for recovery. A solver is likely unnecessary for a handful of regions.

### [Akkio](https://www.usenix.org/system/files/osdi18-annamalai.pdf) · Annamalai et al.

Group related records into small movable shards. Track which regions access each group and select a placement under locality and replication constraints. Migrate groups as access patterns move.

**Measured.** For Facebook's AccessState, relative to full replication in six datacenters, storage footprint fell 40%, cross-datacenter traffic about 50% and write latency 60%. Read latency rose 0.4%. **Try** grouping seats by row or section if they are commonly held together. Measure the migration cost of each group size.

### [Volley](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/volley.pdf) · Agarwal et al.

Estimate where clients are and which objects they access together. Refine placements using dependencies between objects. Apply capacity constraints so that a popular location does not absorb everything.

**Modelled from traces.** On Live Mesh, compared with placement by common client IP, the authors report over 30% lower p75 latency and over 1.8× less inter-datacenter traffic. They also replayed a subset on a distributed testbed. **Try** computing a trace-informed home offline as a comparison. Never feed future traffic to only one online policy.

### [Pileus](https://www.microsoft.com/en-us/research/wp-content/uploads/2013/11/PileusSOSP2013.pdf) · Terry et al.

Clients rank acceptable combinations of read consistency and delay. The client estimates which replica can meet each target using latency and freshness information. It selects a replica per read as conditions change.

**Measured.** In the US client's read-my-writes experiment, Pileus averaged 14.48 ms against 148 ms for the primary. Both met the top target throughout. **Try** local availability-map reads with a freshness bound. Direct the hold itself to the owner.

### [Tuba](https://www.masoud.io/docs/osdi14.pdf) · Ardekani and Terry

A configuration service evaluates observed traffic and the value of meeting clients' read targets. It considers changing replica locations, primary location and synchronization behavior. It accounts for the cost of changing configuration.

**Measured with generated traffic.** With daily regional demand shifts and YCSB B, 95% reads, reconfiguration every two hours raised the fraction of strongly consistent reads from 33% to 54%. **Try** requiring predicted savings over a residence period to exceed handoff cost. Test a sudden reversal during the move.

### [Autoscaling Tiered Cloud Storage in Anna](https://www.vldb.org/pvldb/vol12/p624-wu.pdf) · Wu et al., §6

Anna tracks access frequency per key. A hot key can gain replicas across cores and machines, subject to resource pressure. A lower threshold restores the default replication level when it cools.

**Measured.** In the 100,000-key Zipf experiments at 14 memory nodes, constant replication in Anna v0 stored 13 times the original data size. Selective replication added less than 1% storage. **Try** separate entry and exit thresholds plus a minimum sample count. Baseline durability replication remains a separate decision.

### [Cloudflare Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/) and [D1 read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)

Durable Objects normally start near the first request, with optional placement hints. D1 can maintain a single primary and provision read replicas in every supported region when enabled. Sessions can carry a bookmark so later reads see at least that version.

**Documentation.** No measured migration comparison. I found no promise here that a Durable Object follows shifting demand or acquires concurrent writers. **Try** recording the first real user's region at creation. Keep the directory address stable because [changing the configured home changes lookup](../runtime/README.md).

### [Fly.io LiteFS](https://www.fly.io/blog/introducing-litefs/)

A node obtains a time-limited lease to become the SQLite primary. Other nodes asynchronously apply transaction files and serve reads. Checksums help detect divergent state after failures.

**Engineering report.** No measured ownership-migration workload in this post. Fly explicitly describes a durability tradeoff. **Try** a lagging replacement and a paused old primary in the simulator. A new lease alone cannot recover a missing committed sale.

### [Rivet actor migration](https://rivet.dev/blog/2025-10-20-how-we-built-websocket-servers-for-vercel-functions/), [architecture](https://rivet.dev/docs/architecture/) and [benchmarks](https://rivet.dev/docs/benchmarking/)

Rivet describes routing a key to an actor created near its first caller in its Vercel integration. The control plane can move execution while preserving the address. Sleeping actors release memory and restore durable state on wake.

**Vendor measurement.** The benchmark reports p99 of 1.07 ms for one SQLite row written to a majority across three availability zones and 1.36 ms for a first random read after sleep with a 50 MB database. End-to-end wake p99 was 8.15 ms after at least 10 seconds asleep. Each case had 1,200 samples. None measures cross-region relocation. **Try** billing the first post-sleep read and each activation separately. The sources do not establish demand-driven multi-writer replication.

## A particular seat, username or appointment

A quantity serial identifies a unit **after** allocation. It cannot grant whoever holds an arbitrary ticket the right to sell seat B12. For a first simulator model, use a stable map from each canonical key to its owner and generation. Treat maps at routers as hints. Keep the owner record, current claim, hold generation, expiry and retry outcomes together through handoff. The [current contract](../runtime/CONTRACT.md) already distinguishes same-key order from global order. The ownership key identifies the seat. A separate idempotency key identifies one attempt to claim it across retries. A method that merely names a key can still touch unrelated state, so require a restricted single-key operation for the experiment.

### [Zeus, Locality-aware Distributed Transactions](https://antonis.io/docs/papers/zeus.pdf) · Katsarakis et al., §8

Acquire ownership of the records a transaction needs at the execution node. Serialize competing transfers, then execute locally and replicate the result to backups. Reuse ownership for later writes so locality can amortize the transfer.

**Measured on a cellular handover benchmark.** With two million modelled users and Boston mobility estimates, fewer than 0.5% of transactions requested ownership. Throughput was within 9% of ideal local placement on three and six nodes. This was an in-memory cluster. **Try** sweeping remote writes from rare to alternating on every call. Include the backup traffic in the cost.

### [SLOG](https://www.vldb.org/pvldb/vol12/p1747-ren.pdf) · Ren et al., §§3–4

Each record group has a home region and a count of home changes. The old home orders a move in its log like a write, and stale transactions abort and resubmit after validation. Single-home work can use a regional log, while multi-home work waits for all involved regions.

**Measured.** In the single-home latency experiment almost all transactions took under 10 ms in the basic configuration, against generally over 200 ms for the multi-region Calvin comparison. Moving one record temporarily cut throughput by at most 3% even with a hot set of 10 records. Synchronous remote log replication adds delay. **Try** the paper's simple trigger of three consecutive accesses from another region, alongside a fixed owner. Use a generation even when a seat moves back to its original owner.

### [DynaMast](https://cs.uwaterloo.ca/~bjglasbe/papers/dynamast.pdf) · Abebe et al., Fig. 4a

Sites have replicas and can run reads without moving write authority. A metadata protocol transfers mastership so an update can execute at one site. A cost model learns which placement reduces future transfers while balancing work.

**Measured.** With uniform YCSB traffic split equally between read-modify-write and scan operations, throughput was 2.3× partition-store and twice LEAP. LEAP also localized reads. **Try** counting holds, confirmations and cancellations toward migration. Exclude seat-map views and compare against counting every access.

### [Hermes, prescient partitioning](https://yunshengtw.github.io/papers/hermes-sigmod21.pdf) · SIGMOD 2021, §5.2

A deterministic database knows the next batch of transactions. It jointly plans execution location and record placement to reduce remote access and spread work. A record can stay where later transactions need it instead of returning to its original partition.

**Measured on an emulated workload.** On transactions generated from a Google cluster trace the authors report 29–137% higher throughput than the compared baselines. Scheduling took about 2 ms per transaction in their breakdown. **Try** using only the already queued calls as lookahead. Include batching delay and compare against forwarding immediately.

### [Hermes, linearizable replication](https://antonis.io/docs/papers/hermes.pdf) · ASPLOS 2020, §6.3

Any replica can initiate a write. The writer invalidates the key at other live replicas and uses ordered timestamps to settle concurrent writes. Readers use local valid values and must wait or help recover a stalled write when the value is invalid.

**Measured.** With 5% writes, HermesKV at peak throughput had a median around 1 microsecond and p99 of 69 microseconds. The slower requests included networked writes on a fast local network. **Try** separating view and hold percentiles. Invalidating every remote map reader on every hold would put those readers on the write path.

### [L-Store or LEAP-Store](https://www.comp.nus.edu.sg/~dbsystem/leap/index.html) · [LEAP paper, §3.3 and Table 1](https://www.comp.nus.edu.sg/~ooibc/OwnerTxn.pdf)

The transaction executor looks up each missing record in an owner table and requests a transfer. The old owner can refuse a contested transfer or send the record and invalidate its copy. The recipient reports the new ownership to the partitioner and can finish the transaction locally once it has all the records.

**Measured.** In saturated TPC-C tests with 1%, 5%, 10% and 30% remote data accesses, the abort rate stayed under 4%. Over 96% of committed transactions succeeded on their first attempt. In a separate locality sweep, just 10% remote data access made about 63% of transactions distributed. **Try** measuring ownership transfers per basket. Drop the notification after the recipient gets the record, then retry from a stale route. Do not equate acquiring several keys with an atomic sale.

### [L-Store, A Real-time OLTP and OLAP System](https://expolab.org/papers/l-store.pdf) · Fig. 5

The unrelated lineage-based storage engine keeps compressed base pages. Updates append versions to tail pages, with indirection to find the newest record. A background merge incorporates versions while preserving access to older data.

**Measured.** Short updates at medium contention reached up to 5.09× the throughput of in-place update with history. This is a storage-engine result. I found no regional owner-transfer protocol in this L-Store. **Try** measuring how much immutable seat-map geometry could stay behind when a small mutable claim moves.

### [PLP, Page Latch-free Shared-everything OLTP](https://www.vldb.org/pvldb/vol4/p610-pandis.pdf) · Pandis et al.

Workers own logical partitions inside a shared database. Index and heap layout align physical page access with those partitions. The leaf variant restricts which index leaf can point into a heap page, removing much shared page locking.

**Measured.** In TATP, PLP-Leaf required roughly 1% of the baseline page latching. That is a count of latch operations on a shared-memory machine. **Try** aligning row boundaries with frequently co-purchased seats. Check whether a shared object journal or index still serializes supposedly independent rows.

### [Calvin](https://www.cs.albany.edu/~jhh/courses/readings/thomson.sigmod12.calvin.pdf) · Thomson et al., §6

Order transaction inputs before execution. Participants acquire locks in that order and exchange required reads. Deterministic execution avoids a separate distributed commit decision under the protocol's assumptions.

**Measured.** Nearly half a million TPC-C New Order transactions/s on 100 nodes in the configuration without the agreement protocol. About 10% crossed machines. **Try** an ordered coordinator as a baseline for all-or-nothing groups of seats. Do not treat this throughput as WAN commit latency.

### [FoundationDB](https://www.foundationdb.org/files/fdb-paper.pdf) · Zhou et al.

A transaction reads at a version and reports conflict ranges. Resolvers reject conflicting work before commit and the log makes accepted writes durable. Deterministic simulation exercises recovery under injected faults.

**Measured.** The paper reports a 0.73% mean transaction conflict rate over a month of CloudKit traffic. That average tells little about a last-seat race. **Try** a central conditional claim with retries as the baseline. Record conflicts by key, and check a timed-out commit by operation ID before repeating it.

### [Chubby](https://systems.cs.columbia.edu/ds2-class/papers/burrows-chubby.pdf) · Burrows, §§2.4 and 2.8

A session lease supports an advisory lock. A holder can pass a sequencer containing the lock generation to the protected service. The service must reject obsolete generations for that protection to work.

**Measured in service.** Local-cell read RPCs took under 1 ms. The log typically added 5–10 ms for writes including locks, with much longer waits possible after a caching client failed. **Try** pausing the old owner, moving the key and delivering its delayed confirmation. Enforce the generation at the durable point that accepts the sale. Two isolated journals checking their own generations cannot fence each other.

### [Seats.io hold tokens](https://docs.seats.io/docs/api/hold-tokens/) and [temporary holds](https://docs.seats.io/docs/api/temporarily-hold-objects/)

Rendering a chart with a session can create a hold token. Selecting an available seat temporarily excludes other buyers. Expiration releases the seats, and the [booking API](https://docs.seats.io/docs/api/book-objects/) accepts the token to check that the person confirming made the hold.

**API behavior.** The documented default of 15 minutes is a configuration value. No measured workload or internal placement is disclosed. **Try** a hold token that survives a page refresh and is bound to the exact seat and generation. Race a stale confirmation and expiry against a later buyer's hold.

### [Ticketmaster Availability API](https://developer.ticketmaster.com/products-and-docs/apis/partner/availability/) and [Partner API](https://developer.ticketmaster.com/products-and-docs/apis/partner/)

An inventory query can show unsold seats alongside section-map information. The inventory may be cached, and Ticketmaster advises against using it inline to decide an active purchase. A separate reserve call creates a cart with a hold time for checkout.

**API behavior.** No measured workload or per-seat routing protocol is disclosed. **Try** a cheap regional map followed by an authoritative hold. Measure how often a displayed seat is gone when the buyer acts. Keep this distinct from double booking.

## Which costs can only move?

### [Coordination Avoidance in Database Systems](https://arxiv.org/pdf/1402.2237) · Bailis et al.

Start from a valid common state and let sites commit independent valid changes. If merging reachable states can violate the invariant, the operations fail the paper's invariant-confluence test. Giving sites disjoint namespaces can make generated identifiers compatible, while two buyers choosing the same name can still conflict.

**Theorem and measurement.** Under the paper's availability, convergence and transactional assumptions, invariant confluence characterizes when coordination can be avoided. The specialized prototype exceeded 12.74 million New Order transactions/s on 200 servers. That workload exploited application semantics and did not give both sides permission to award the same chosen key. **Try** a two-site partition and two contenders as the first check for every new claim design.

- **Last unit.** Suppose a disconnected holder may have spent the only unit. The other side sees the same history whether it did or did not. Reissuing risks double spend. Waiting, refusing or stranding the unit loses availability or utilization. Moving the unit earlier moves the wait. No result here forces a one-second p99.
- **Burst.** A disconnected site cannot immediately authorize more than its unspent grant without another source of rights. Giving every region the full burst reserve is impossible when those reserves sum to more than the balance. A better predictor improves the usual case. It cannot cover all surprise bursts.
- **Chosen key.** Two isolated owners cannot both promise success for the same free seat. One must own the decision or the callers must coordinate. A group spanning owners adds another decision if it must succeed as a whole. Spreading independent keys cannot parallelize conflicting decisions on one key.
- **Cold object.** A first request cannot reveal whether more will follow. Paying for a replica now can waste work, and delaying creation can make the next request remote. CDDR gives a bound for one communication model. I found no lower bound forcing the observed 2.4× bill or a one-second wake period.
- **External cost.** No escrow scheme enforces a hard budget if irreversible work may cost more than the amount reserved. In the [existing simulation](../plan/benchmark.md), using average output as the hold overspent even centrally. Require a real upper bound, a provider-enforced stop or an explicit loss policy.

## Eight simulator experiments, in order

These are hypotheses. Size estimates cover a simulator prototype and focused checks by one engineer. Small means roughly 1–2 days, medium 3–5 days and large 1–2 weeks. They exclude production rollout and a full correctness review. Risk describes how easily an implementation error could create duplicate spending or duplicate ownership.

| Rank | Change and control | Expected effect | Risk to never overspend | Size |
|---|---|---|---|---|
| 1 | **Recall once near exhaustion.** Compare current gather with a per-quantity drain. Stop new speculative grants, recall all once, route shortages to the leader and reopen only after sustained recovery. | Fewer serial trips at the end. Could raise leader queues or strand stock behind a partition. | **Medium.** Spend only returned ranges. Track outstanding grants across the transition. A silent holder still blocks a definitive negative answer under the contract. | Medium |
| 2 | **Sleep promptly when alone.** Run the existing sleep eligibility check after the last durable reply, with the idle delay reduced. Compare cold objects at the same home. | Cut billed awake time without changing placement. Frequent wakes may erase the saving. | **Low** if all obligations still block sleep, including pending topology and recovery work. | Small |
| 3 | **Refill before bursts.** Size low water from a high percentile of units requested during a refill round trip, including queue and commit time. Compare recent peak, moving average and a fixed historical floor. | Fewer misses just after quiet periods. Larger shares can harm moving demand. | **Low.** Change requests for rights only. Cap by available stock and count each queued call once. | Medium |
| 4 | **Require evidence before spawning.** Keep one leader until repeated regional demand saves enough round trips to pay for activation, gossip and retirement. Compare identical first-user homes. | Avoid tuning a cold budget into the expensive hot path. The first burst still pays a remote trip. | **Low** with the existing lifecycle. Do not forget a retiring copy with outstanding stock. | Small |
| 5 | **Separate speculative refill from a blocked order.** When no order waits, grant spare pool stock only. If the pool is empty, send a retry hint without gathering or declaring exhaustion. | Remove needless recalls, especially when several regions hit low water together. Some later orders may block. | **Low** if a missed prefetch never counts as a grant or a global refusal. | Small |
| 6 | **Let the leader place returns by demand.** Compare greedy collection, equalizing two shares and proportional rebalancing of several holders. Use peer estimates to select donors but keep transfers through the existing bank first. | Better use of stock when demand shifts. More messages if estimates go stale. | **Medium.** Debit donors durably, apply each return once, and never restore it on a lost reply. Direct peer transfers would need additional durable accounting. | Medium |
| 7 | **Choose a home per object and move only after payback.** Compare first real user, fixed home and recent demand weighted by saved latency. Include snapshot size and idle time. | Faster cold calls from outside the default region and fewer moves driven by borrows. | **Medium.** Keep one stable directory identity. Race concurrent creation, reset and migration. A location hint cannot create a second leader. | Medium |
| 8 | **Move a fenced seat group.** Compare a central table, static row owners and moving a row after repeated remote writes. Seal the old owner, transfer claims and retry records, then activate the next generation. | Local holds for stable regional demand across many rows. Alternating writers may do better with forwarding. | **High.** A lost handoff cannot reopen the old owner. Route multi-owner baskets through an ordered protocol or exclude them from this prototype. | Large |

**How to judge them.** Replay the same seeds and arrivals for every policy. Run Azure, BurstGPT, moving demand, a synchronized burst, a draining budget with refunds, and cold budgets that become hot. Give every online estimator the same past history. Show a future-informed control separately. Break down p99 by successful admission, true refusal, false refusal and uncertainty. Count time in the queue, gossip before borrow, each recall round, forwarding and durable commit. Also report money served, rights stranded, messages, rows, awake time and moves.

For ownership, compare independent seats, competing buyers for one seat, adjacent groups, alternating regions and a region that stays hot. Charge for stale routes, retries and handoff bytes. Drop replies after a durable return, grant, seal, activation and confirmation. Restart either side and deliver old messages after the key moves back. Check unique serials, conservation including transit, one final outcome per retry key, and at most one confirmed buyer per seat. [Review finding 1](../REVIEW.md) explains why an unanswered return must never be restored to the donor.

