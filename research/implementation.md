# Implementing an elastic object

Research snapshot, 24 December 2026. Platform facts below link to documentation and source. The protocols, thresholds and sizing examples are proposals for this project. The only new runtime experiment here is a local Blood/Wasm compatibility check.

**Start with one SQLite-backed Durable Object per cold key.** Keep it as the stable directory when the key heats up. Add read copies first, then a small number of durable regional writers. For a flash sale, allocate inventory to those writers before opening. Each purchase must have one retry destination and one durable debit. Move the exclusive role only after replication, recovery and fencing work.

## 1. Define the contract before routing

| Method | A successful return means | Decision point |
| --- | --- | --- |
| `read` | A snapshot with a membership version, exclusive log position and per-writer progress. A requested freshness or session bound must hold or the call must wait, reroute or fail. | Local snapshot selection |
| `merge` | The origin committed the update and its replication obligation. Other copies converge after delivery. Return a receipt. The global total can still change. | Local durable transaction |
| `exclusive` | A linearizable operation on specified leader-owned fields, including across handoffs. | Current leader's fenced durable transaction |
| `reserve` with escrow | A unique claim against inventory already delegated to this writer. Local exhaustion can return `retry_later` even with stock elsewhere. | Local serialized conditional debit |

Escrow protects a specific invariant by delegating scarce rights. Arbitrary check-then-decrement code on a snapshot remains unsafe. Specify which fields each method can observe and change. For example, the leader can rename a sale without observing every view counter. A global `closeSale` promising no later admission must revoke all selling authority and wait for every writer to durably seal, including transfers in flight. Block activation of new writers during this barrier. If a writer is unreachable, closing remains pending. Similarly, a global reset needs a sealed generation so late deltas cannot resurrect the previous sale.

The [Rust prototype](../experiments/elastic-prototype/RESULTS.md) preassigns a total input order and waits for each earlier merge prefix before an exclusive. The [simulation](../experiments/simulation/RESULTS.md) lets the leader act on lagging data. These are different contracts. To implement the former across independent routers, sequence conflicting operations or freeze all affected writers, drain their final contiguous prefixes, commit the exclusive and reopen under a new generation. A cached directory and local sequence numbers alone supply no such total order. Route ambiguous methods through the leader from day one.

## 2. Cloudflare as a host

### Constraints that affect the design

- **Placement.** The first `get(id, {locationHint: "weur"})` influences placement. Without a hint, placement generally follows the initial caller. Later hints have no effect. Hints include `wnam`, `enam`, `weur`, `eeur`, `apac`, `apac-ne`, `apac-se` and `oc`. The [location guide](https://developers.cloudflare.com/durable-objects/reference/data-location/) lists `sam`, `afr` and `me` but says they currently fall back elsewhere. In particular, simulated South America may land in eastern North America. Measure RTT to actual instances. There is no public operation to relocate an existing ID on demand. [Class migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) manage code and namespaces.
- **Jurisdiction.** Derive IDs inside `env.COPIES.jurisdiction("eu")`, `"us"` or `"fedramp"` where required. The same name can identify different objects across jurisdictions. Apply the constraint to directory, standby, outbox and copies. The [restriction](https://developers.cloudflare.com/durable-objects/reference/data-location/) covers DO execution and persistence. Calling Workers can run elsewhere and IDs may be logged outside the jurisdiction. Keep personal data out of names.
- **RPC.** A DO can call another DO through a namespace binding on `this.env`. Extend `DurableObject`, expose public methods and invoke them on a stub with compatibility date at least 2024-04-03. [Delivery ordering](https://developers.cloudflare.com/durable-objects/api/stub/) applies through one stub, with no global order across stubs or guarantee that async handlers finish in order. Replace a failed stub. [Runtime retries](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/) cover some transport failures, exclude overload and do not deduplicate separate client attempts. Keep IDs stable across retries, redirects and deployments.
- **Storage.** Use [SQLite and `ctx.storage.transactionSync`](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) for multi-statement local changes. Keep network awaits outside transactions. Recheck epoch, role and generation inside the transaction after any await. Retain the default output gates. A transaction cannot span two DOs. I found no public DO API for directing reads to managed followers in the [DO documentation](https://developers.cloudflare.com/durable-objects/). [D1 read replication and Sessions](https://developers.cloudflare.com/d1/best-practices/read-replication/) apply to D1 databases. Internal durability replicas do not give the app another endpoint.
- **Scheduling.** Each object has [one alarm](https://developers.cloudflare.com/durable-objects/api/alarms/), with at-least-once delivery and up to six automatic retries on throw, starting at two seconds with exponential backoff. Persist a due-work table, arm the earliest deadline, process bounded batches and rearm. Ensure there is a durable wakeup before acknowledging queued work, plus a periodic independent repair sweep for missed scheduling and exhausted retries. Flush opportunistically on active traffic. A 50 ms alarm deadline is no real-time guarantee.
- **Live updates.** Terminate clients on read copies using `ctx.acceptWebSocket`, restore through `ctx.getWebSockets()` after constructor reentry and store a subscriber cursor in `serializeAttachment`. [Attachments](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) survive hibernation but disappear on disconnect. Keep replay state in storage. [The API cap](https://developers.cloudflare.com/durable-objects/api/state/) is 32,768 sockets per DO, often impractical under load. A role handoff cannot move an open socket. Send a reconnect cursor or keep the gateway stable.
- **Sizing.** [Current limits](https://developers.cloudflare.com/durable-objects/platform/limits/) include a soft 1,000 requests/s per single-threaded object, 30 s default active CPU per request configurable to 5 min, six simultaneous outgoing connections per request, 8 MB per SQLite row/string/blob and 10 GB per paid object (1 GB free, 5 GB free account total). [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) include 128 MB per isolate, potentially shared. Chunk and checksum snapshots, bound memory and concurrent RPCs, and shed load before queues saturate.

### Routing and lifecycle

1. **Separate identity from placement.** Use names such as `directory/<tenant>/<key>` and `copy/<tenant>/<key>/<region>/<slot>/<incarnation>`, encoded unambiguously. Directory state holds membership revision, leader epoch and ID, writer set, schema, pending transitions and sealed prefixes. Cold execution can live in the directory DO itself. Worker routers cache routes, refresh on expiry or `moved` and cap redirect hops. Avoid one directory RPC per request. A cached route never grants authority.
2. **Measure demand at ingress.** Aggregate by original client region and method class. Send periodic samples from serving DOs. Use EWMA demand, p95 queue delay, overload and replication lag. As an initial experiment add capacity after three windows above 60% of measured sustainable load, retire after a minute below 20%, and prewarm scheduled sales. Include a replica budget and an emergency path for spikes. Add read-only slots before creating more independent writers.
3. **Bootstrap privately.** Record a pending member. Take a consistent checkpoint with schema, digest and vector of applied prefixes, pin subsequent log entries, stream immutable chunks and replay the tail. Publish only after catch-up. Start with zero rights and a fresh writer identity. Rate-limit snapshot traffic. If dirty bytes/s exceed transfer capacity, throttle, split the data or stop trying to pre-copy.
4. **Retire safely.** Stop new routing, durably reject fresh writes, settle pending transfers, return unused rights and replicate the final log prefix and retry records. Keep a tombstone or redirect for old routes. Preserve old operation outcomes through the retry horizon and reject expired IDs thereafter. Never recycle writer sequence space. A disconnected writer remains a member for safety until it can be fenced and reconciled.

### Handoff without a split brain

Use a durable directory state machine with one outstanding transfer ID. Keep the leader role separate from an escrow writer identity. Moving the former need not move any inventory.

1. Directory records `preparing(e, A, B, transferId)`. Create B with a new hinted ID. A still handles exclusives. B accepts snapshot chunks and log entries only, including retry results and outstanding effects.
2. A serializes a durable `sealed(e, transferId, lastIndex)` record with its last commit. From then on even a restarted A rejects new epoch-e commits, including previously suspended handlers. Quiesce effect dispatchers and retain outcome IDs. B acknowledges durable contiguous installation through `lastIndex` and checks the state digest.
3. Only after both acknowledgments does the directory compare-and-swap the expected transition to `active(e+1, B)`. B verifies that committed assignment and persists activation before serving. All activation and seal messages are idempotent and reject older generations. Old routes refresh or forward once with the same operation ID.
4. On timeout, read durable phase records and resume. Abort only before sealing with a protocol that excludes delayed seal messages, or more simply always finish an initiated move. After sealing, never unseal A in the old epoch. Recover the same DO ID on restart. If A is unreachable before proof of sealing or the last committed data is missing, **stall exclusives**. An epoch stored solely in a directory cannot stop a disconnected A from writing its own database. Automatic failover requires an authoritative commit log with quorum fencing on every commit or an equivalent proved protocol.

Use an outbox with stable effect IDs and downstream idempotency for payment and ticket delivery. A seal cannot retract an already-sent request. Reconcile ambiguous outcomes with the provider before retrying or releasing inventory.

## 3. Throughput, replication and cost

Let `λ` be offered operations/s, `r,m,x` the fractions of reads, merges and exclusives summing to one, `N` the active serving copies, and `W` the subset originating merges. For a separate leader with measured exclusive capacity `μx` and homogeneous, perfectly balanced copies of capacity `μc` on the local mix, a first optimistic bound is

`λ ≤ min(μx / x, N μc / (r+m))`, omitting zero denominators.

For actual sizing check every bottleneck. If a node spends `cr, cm, cx` seconds per operation, its utilization is approximately `λr_i cr + λm_i cm + λx_i cx + replicationCPU_i + maintenanceCPU_i`, where each `λ*_i` is that node's assigned rate. Keep this below one core with burst headroom. Also check RPC rate, transaction latency, bandwidth, disk growth, one hot region and tail latency. With 5% exclusives and **assumed** 1,000 exclusive ops/s, the leader bound is 20k/s. At 12k/s, 11,400 non-exclusive calls/s already require about 12 separate copies at the DO soft limit, or 19 at 600/s before replication. Five regions alone do not supply that capacity. Batching `b` operations costs approximately `logic + fixed/b` per operation plus batch wait. Cap batch age and bytes and measure each commit path.

The [simulation](../experiments/simulation/RESULTS.md) found 12k/s at 80/15/5 and 48k/s with batching plus continuation shipping under its 99% success and 400 ms p99 criterion. Its 4k/s single-DO comparison comes from simulated CPU costs. It omits real storage and failure overhead. The [in-process benchmark](../experiments/elastic-prototype/RESULTS.md) reached 7.75× at 50/40/10 with eight replicas **plus** a leader, yet under light load raised p99 from 14 µs to 2.4 ms. Neither predicts a deployed DO throughput or migration pause. Split independent keys when exclusive work dominates. For dependent calls, send a named multi-step command to the owner to pay one WAN round trip.

### Delta protocol

Use the join semantics of [Almeida, Shoker and Baquero](https://arxiv.org/abs/1603.01529). Each mutation emits a lattice fragment `d` such that `s′ = s ⊔ d`. Join must be associative, commutative and idempotent. For a grow-only counter, writer A sends its new cumulative component `{A: 19}` and receivers take componentwise max. A repeated `+1` would double count. Deduplicate client commands separately, before allocating a new component value.

Persist a stream per writer incarnation with sequence range, dependency frontier, payload and schema. In one local transaction save the new state, request result and replication outbox. Receivers durably join and acknowledge contiguous prefixes, request holes and exchange periodic digests. For causal delta intervals, require that the receiver dominates the sender's state at interval start, or supply missing dependencies first. This matters when an incoming transfer finances an outgoing one. A maximum sequence seen across a gap is an unsafe acknowledgment. Coalesce only when the replacement carries all covered effects and necessary causal context. Retain tombstones and logs until all relevant members acknowledge or are sealed and forced to rebootstrap. Limit backlog, use checkpoints for long outages and apply backpressure before disk fills.

For `N` peers sending every `G` seconds, all-to-all produces `N(N−1)/G` directed calls/s. A hub with bidirectional periodic exchanges as two separate calls per spoke costs `2(N−1)/G` and concentrates load. Fixed fan-out `f` costs `Nf/G` attempts/s. [Randomized rumor spreading](https://archive.cone.informatik.uni-freiburg.de/pubs/rumor.pdf) motivates logarithmic rounds in ideal well-mixed networks. No deterministic deadline follows. For uncompressible deltas of `d` bytes, delivering every write everywhere requires at least `λ × m × d × (N−1)` payload bytes/s across links, before retries, headers and repairs. A smaller fan-out can reduce calls while increasing queueing and duplicates. Start with a handful of regional writers and feed local readers through regional relays. Keep writer-vector size `O(W)` independent of read-copy count.

### Freshness that can be enforced

A newly received snapshot may already omit old writes. Advertise a session token containing the originating incarnation and sequence or a causal frontier. Serve read-your-writes only at a replica dominating it, otherwise wait or route to a sufficiently informed source. A lagging leader also has to catch up.

For a real-time bound `Δ`, certify that the current generation covers **every** writer, including the leader. One technique avoiding cross-machine clock comparisons is to start a fresh round at the reader, query a strongly consistent membership, collect a durable prefix barrier from each writer, apply through those frontiers and revalidate membership. Retry if membership changed. Require the interval from round start to snapshot selection to be at most `Δ` on a trustworthy elapsed clock. Every write finished before round start is then included, assuming membership changes preserve sealed prefixes. Cache proof only for the remaining budget measured from round start. This is expensive. A cheaper heartbeat scheme needs closed-through timestamps, bounded clock error, contiguous delivery and safe membership changes. [Workers clocks advance on I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/). I could not verify a hosted clock-skew guarantee. Offer measured lag as an SLO by default and fail closed for an unprovable hard bound. The simulated 125 ms p99 at 50 ms gossip leaves the slowest 1% unconstrained.

### Cloudflare bill

[Paid DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) at this snapshot, excluding Worker front-end usage and the plan minimum, charges rounded billable units above monthly included usage.

| Dimension | Included monthly | Additional rate |
| --- | ---: | ---: |
| Requests | 1 million | $0.15/million |
| Active duration | 400,000 GB-s | $12.50/million GB-s |
| SQLite rows read | 25 billion | $0.001/million |
| SQLite rows written | 50 million | $1/million |
| SQLite storage | 5 GB-month | $0.20/GB-month |

A top-level stub call normally creates one billable RPC session. Alarm invocations count as requests and `setAlarm` as a row write. Count index updates, outbox records and acknowledgment writes. A socket upgrade costs a request, incoming WebSocket messages count 20:1 for request billing and outgoing messages are free of that charge. Duration is shared across concurrent work on the same DO and billed at 128 MB per active object. Ordinary accepted sockets or recurring timers can prevent hibernation.

**Worked example.** Five peers, 50 ms ticks, full mesh, one stub call per directed edge per tick, including empty batches, for 30 days yields 400 RPC/s or 1,036,800,000 calls. With the full request allowance available, that rounds to 1,036 million billable requests, **$155.40 for RPCs alone**. One SQLite row write per call would separately cost **$987** after 50 million included and rounding. A star with eight directed edges sends 160 calls/s. Suppress empty sends, piggyback acknowledgments and slow idle heartbeats. Track cost per successful business operation, including attempts and repair. The simulator's cross-region byte price is a modeling assumption.

## 4. Escrow for a flash sale

[Barbará and Garcia-Molina's demarcation protocol](https://www.cs.princeton.edu/research/techreps/25) moves safe local limits. [Balegas et al.'s bounded counter](https://arxiv.org/abs/1503.09052) implements transferable rights with monotone components. For one sale generation and fixed capacity `C`, assign nonnegative integer grants `g_i` once, with `Σg_i = C`. A reserve pool is just another owner. Give every writer exactly one serialized durable owner of its row.

- `T_ij` is cumulative rights sent from i to j. Only i increases it. `D_i` is cumulative debits, including holds. `R_i` is cumulative valid releases at their original owner. Merge all three by componentwise maximum.
- Owner i computes `available_i = g_i + Σ_j T_ji − Σ_j T_ij − D_i + R_i`. Use checked integers, validate positive quantities and include only durably received credits. Its own outgoing and debit state must always be complete. A local debit or grant requires sufficient availability in the **same transaction**.
- A borrow request has a durable unique ID. The donor records its decision, increments `T_ij` and enqueues its new cumulative total atomically. Duplicate requests return the original decision. A lost reply leaves rights in transit. Replay the total until acknowledged. A timeout does not restore rights at the donor.
- Route each purchase ID to a stable writer for its lifetime, e.g. issue a ticket attempt token bound to sale, writer incarnation, quantity and request ID. Reject a retry with a changed payload or wrong owner. If clients supply IDs that can first arrive anywhere, assign ownership deterministically under a stable partition map or claim the ID via a serialized registry. Local dedup across two independently chosen owners cannot guarantee uniqueness.
- A hold, confirmation, expiry and cancellation share one order state machine. Commit debit and hold together. Confirmation keeps the debit. Only one permitted terminal release restores it, once, at the original owner. Charge through the outbox and reconcile payment ambiguity. For numbered seats, escrow disjoint seat IDs or serialize per seat. A quantity bound alone cannot prevent two claims for seat A17.

**Safety argument.** Start with total available rights `C`. A debit converts free rights to held or sold units. A valid release reverses that conversion. A transfer first takes rights away, then delivers them at most once through cumulative max. Across authoritative rows, free rights plus undelivered rights plus net active claims equal `C`. Equivalently, summing the equation with all transfers delivered cancels every transfer. Partial knowledge of inbound credits only reduces spendable rights. Since each step preserves nonnegativity, net claims never exceed capacity. This assumes one fenced writer per row, durable recovery, no independent rollback, no overflow and authenticated grants. A random observer's partially merged view is unsuitable for admission.

**Rebalancing policy to test.** Seed grants by forecast demand. Estimate local consumption `q_i` in units/s, use p99 refill delay `L` including retries, and request a batch at `ceil(q_i L) + burstMargin`. Top up toward two such windows. Pick a donor with the largest reported slack. The donor recomputes under lock and transfers at most half its surplus above its own floor. Permit one in-flight request per borrower, jitter retries and relax batch floors near sellout. For example, with 60/40 grants and 58 sold at A, A has two left. If B has sold none and sends ten, its 40 immediately becomes 30 and A reaches 12 only on receipt. Delivery twice still leaves 12. During partitions wait or reject when empty. Report global sold-out only after accounting for unobserved rights, holds and transfers. Full pairwise metadata is `O(W²)`. A reserve hub reduces transfer edges to `O(W)` but can bottleneck refills.

## 5. Rivet port and engine changes

**Version matters.** The [Rivet v2 launch](https://rivet.dev/changelog/2025-09-04-rivet-v2-launch/) described FoundationDB as an enterprise backend and advertised multi-region support. The current [source snapshot bbf7953](https://github.com/rivet-dev/rivet/tree/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c) and [architecture](https://rivet.dev/docs/architecture/) describe another design. Nodes running `registry.start()` connect outbound to a control plane that schedules, wakes and routes to actors. Actor addresses survive node movement. [Per-actor volumes](https://rivet.dev/docs/deploy/self-host/control-plane/storage/) back SQLite with recent writes on replicated control-plane disks and offload to object storage. The [workspace manifest](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/Cargo.toml) and [Epoxy source](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/engine/packages/epoxy/src/lib.rs) show Depot and Epoxy. I could not verify an active FoundationDB dependency for this actor path.

The [self-host guide](https://rivet.dev/docs/deploy/self-host/control-plane/multi-region/) currently limits a control plane to one region, spread across availability zones. [Epoxy's consensus implementation](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/engine/packages/epoxy/src/consensus.rs) retains a Paxos-shaped record with local voting scope and no remote proposal round. Datacenter metadata and node pools alone give no cross-region quorum. I could not verify a generally available managed-cloud API for live cross-region actor migration or active read copies. Check the deployed release before relying on older region examples.

**Library port first.** Keep the protocol and its test vectors independent of hosting.

1. Register `directory` and `copy` with `actor({ db: db(...), createVars, actions: {...} })` and `setup` from [RivetKit](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/README.md). Use `client.copy.getOrCreate([tenant, key, region, slot, incarnation])` with string components. This key selects an identity. Pick a regional endpoint separately. For a WAN experiment use independent regional control planes with one authoritative directory and explicit inter-region transport. Do not let each cluster create its own authoritative directory for the same key.
2. Expose read, apply, receive-batch, seal and install [actions](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/docs/actors/content/docs/actors/actions.mdx), authorizing control operations separately. Actions can interleave at every await. Use [`c.db.transaction(async tx => …, {name: "reserve"})`](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/docs/actors/content/docs/actors/sqlite.mdx) and only the transaction handle for related SQL. Keep caches in `c.vars`, flush outboxes after commit, use [`c.schedule.after`](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/docs/actors/content/docs/actors/schedule.mdx) for repair and `c.broadcast` for subscriber updates.
3. [Actor forks](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/docs/actors/content/docs/actors/fork.mdx) provide a copy-on-write starting point with a new ID and independent future writes. They copy SQLite, schedules and workflow progress. Prefer explicit projection snapshots. If using a fork, bind authority to the actual actor ID and namespace, default to inactive, clear copied schedules, pending effects and writer permissions in `onFork`, then authorize the new incarnation. Namespace forks skip `onFork`. I did not verify cross-cluster fork support.

**Possible engine extension.** [Pegboard key reservations](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/engine/packages/pegboard/src/actor_key.rs) and the [actor state machine](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/engine/packages/pegboard/src/actor_machine/mod.rs) are natural integration points. Resolve a logical key to a versioned placement group, schedule each physical incarnation independently, and route by method metadata in the gateway. Retain the engine's per-activation [epoch](https://github.com/rivet-dev/rivet/blob/bbf7953e83e8736d6376f66f0e2dd51d9f9ba70c/engine/packages/pegboard/src/epoch.rs) and add a separate logical leadership generation enforced at commit. A read follower could consume ordered storage checkpoints and a change stream. Concurrent writers require semantic deltas because independently edited SQLite pages have no generic join. Add cross-region log durability and quorum-backed membership before offering automatic failover. This extension would require engine changes.

## 6. Blood as a checked kernel

The [Blood repository at 756b12d](https://github.com/anomalyco/blood/tree/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1) now includes compiler and standard library source. It still describes an early pre-alpha with ownership-checker gaps.

- [Effects](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/docs/guide/effects.md) declare services via `needs { S }` and typed errors via `fails { E }`. Roots wire layers with `provide { Layer } { … }`. Replacement layers can record or simulate time and I/O. I found no documented capture of a suspended stack or resumable effect handlers. Persist an explicit state machine for multi-step work.
- [Concurrency](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/docs/guide/concurrency.md) includes scoped fork/join, cancellation, `race`, `all`, channels and `par_map`. [`std.Portable`, `std.Shareable` and `std.Storable`](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/std/copy.blood) address thread transfer, shared access and ownership beyond a frame respectively. The [checker](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/compiler/check/service.blood) also checks shareable layer state. These markers supply no network codec, schema compatibility or proof of replay safety. Exclude handles, unsafe paths, unlogged imports, mutable shared references and schedule-dependent decisions from the kernel.
- Ordinary view parameters and a restricted service set make read candidates easy to identify. An empty service list alone cannot certify commutativity, determinism or invariants. Require a reviewed lattice implementation and restrict merge code to returning a delta. Default to exclusive when proof obligations are unclear. Generate a method manifest, codecs and host wrappers before changing the compiler.

Illustrative syntax only. The merge example maintains a high-water mark with `max`. It cannot authorize purchases.

```blood
namespace demo.sale;

@derive(Copy)
struct Sale { peak: u64, price: u64 }

service Coordinate {
    fn require_leader()
}

elastic object Tickets {
    read fn peak(s: Sale) -> u64 { s.peak }

    merge fn observe(n: u64) -> u64 { n }

    exclusive fn reprice(mut s: Sale, cents: u64) needs { Coordinate } {
        Coordinate.require_leader()
        s.price = cents
    }
}
```

`elastic object`, the three method modifiers, and the mapping of `observe` to a `max` join on `Sale.peak` would be new. Specify that mapping in the generated manifest. `Coordinate` is an application-defined service using existing syntax. A layer can check a host-supplied role, while the host transaction must still fence the actual commit. For today's compiler remove the wrapper and modifiers, use ordinary functions as in the [local kernel](../experiments/elastic-prototype/blood/main.blood), and keep role checks in the host.

### Can it run in a Worker today?

**Yes for a freestanding exported function.** The [target list](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/docs/targets.md), [FFI guide](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/docs/guide/ffi.md) and [Wasm benchmark](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/bench/wasm/README.md) document `blood build app.main --target wasm32-unknown-unknown --emit cdylib -o kernel.wasm` with Wasm-capable Clang and `wasm-ld`. Substitute the actual package entry point. Declare `@export` symbols and package FFI permissions. Use scalar arguments or versioned buffers, rebuild typed views after memory growth, free scratch allocations and use JS `BigInt` for 64-bit integers. `PoolTasks` runs inline at width one on wasm32. Keep networking, SQLite, alarms and parallelism across objects in TypeScript.

[Wrangler imports](https://developers.cloudflare.com/workers/wrangler/bundling/) a bundled `.wasm` file as a precompiled module. [Workers](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) can instantiate it directly. Share compiled code, isolate mutable instance memory per object or call and avoid holding borrowed buffers across awaits.

**Local test performed.** The checked-in [Blood module](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/site/wasm-bin/derived.wasm) matched the local copy byte-for-byte by SHA-256 (`dbbd7802a83b3459c998440eaa382dc2a52fe90a1b3ba29cefbd5ea6f939913a`). I loaded it as a Wasm module in an in-memory `workerd test -b -` configuration, workerd 2026-12-17, compatibility date 2026-12-01. The test passed with zero imports. [The exported function](https://github.com/anomalyco/blood/blob/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/site/derive/browser.blood) encoded six moons and a true flag as 13.

```js
import mod from "./derived.wasm";
export default {
  async test() {
    const { exports: e } = await WebAssembly.instantiate(mod, {});
    e.__wasm_call_ctors?.();
    if (e.derived_flags(6, 1) !== 13) throw Error("wrong result");
  }
};
```

This exercised an existing binary in the local Worker runtime. A new compilation of this project's kernel, hosted deployment, target-specific imports and production performance remain unverified.

## 7. Placement, failures and validation

### When should the leader move?

For candidate region `j` minimize `Σ_i λx_i × RTT(i,j)` over allowed placements, weighting only exclusive demand at its original ingress. Compare measured service time and worst-region p99 too. Penalize queueing, cross-region dependencies, bytes and downtime. Move only if expected saved request-milliseconds over a forecast horizon exceed the transfer and disruption cost in the same units. The [simulation](../experiments/simulation/RESULTS.md) tried a 25% improvement threshold and five-second cooldown. Its EU shift improved the global exclusive median from 81 to 4 ms while p99 rose from 215 to 228 ms. Start by observing several windows, enforce a tail budget, rate-limit moves and test oscillation. Treat [Orleans locality-aware placement](https://learn.microsoft.com/dotnet/orleans/grains/grain-placement) as related work. The exact policy above is proposed here.

### Failure contract

| Event | Continue | Stop or recover |
| --- | --- | --- |
| Read copy crash | Route to another qualifying copy | Rebootstrap from verified checkpoint and tail |
| Writer crash after commit, before reply | Other writers spend only their own rights | Reopen the same durable identity, look up request ID and replay outbox. Quarantine its rights if state was lost. |
| Leader crash during handoff | Independent merges, funded sales and qualified reads | Recover phase by transfer ID, verify the seal and final prefix, then resume. No timeout promotion. |
| Partition or frozen directory | Already authorized independent operations within their limits | Block membership changes, incompatible barriers and unprovable freshness. Reconcile gaps on heal. |
| Storage full, schema mismatch or overload | Serve proven safe reads | Stop affected writes before acknowledgment, shed with retry guidance and repair. Never restore one old writer snapshot into a live sale. |

### How to establish correctness

1. **Write a sequential spec and small model.** Include two writers, two rights, two leaders, duplicate commands and a transfer in flight. Exhaustively explore reserve, cancel, send, deliver, seal, activate, crash and restart. Check conservation, one committed outcome per ID, unique ticket assignment, at most one enabled leader and no stale-epoch commit after cutover. Model durable and volatile fields separately. State liveness assumptions explicitly, including eventual delivery, recovery and fair scheduling. Blood's [`pkg/verify`](https://github.com/anomalyco/blood/tree/756b12d5b0a93cb381723e6a3dbfa18d97f25ff1/pkg/verify) supports finite-state exploration. A bounded pass alone gives no proof for arbitrary cluster sizes.
2. **Property-test each CRDT.** Generate reachable states and validate join laws, monotonicity and equivalence of full-state and delta application. Drop, duplicate and reorder batches, transfer rights onward before the earlier message reaches observers, replay old snapshots and repair gaps. After quiescence and complete delivery require identical materialized state and inclusion of every acknowledged operation.
3. **Run the same protocol under deterministic simulation.** Inject transport, storage, timer and random interfaces following [FoundationDB's approach](https://apple.github.io/foundationdb/testing.html). Crash at each commit/send/ack boundary, delay a seal past a restart, exhaust alarm retries, inject skew, restore a stale router and partition a donor during a purchase. Replay seeds and shrink failures. Blood's `blood test --engine vm` with `Tasks.Deterministic` and `SimClock` helps test a kernel. The network and persistence model still need to be written.
4. **Exercise live histories.** Record invocation, completion, result, operation ID, epoch, writer, sequence, observed frontier and fault schedule in a Jepsen-style harness. Check the [linearizable](https://jepsen.io/consistency/models/linearizable) subhistory against a sequential model with [Porcupine](https://github.com/anishathalye/porcupine) or [Knossos](https://github.com/jepsen-io/knossos). Keep ambiguous timeouts as potentially committed, reconcile by ID and partition the checker only across genuinely independent keys. Check escrow conservation and uniqueness over the entire sale. Validate snapshot tokens and freshness separately. A correct final count can hide two successes for one ticket.
5. **Benchmark three real regions.** Compare one DO, static shards, read copies, then escrow and handoff under the same open-loop arrival traces. Include a cold spike, steady load, repeated shifts, final-ticket contention and recovery. Sweep exclusive share, delta size, writers, fan-out and batch delay over multiple seeds. Record offered and committed rates, timeouts, regional p50/p99, oldest missing write, replication backlog, stranded rights, refill waits, handoff pause and billed units. Reject a speedup with weaker advertised semantics, missing acknowledgments or any safety violation.

## Top 10 pitfalls

1. **Centralizing routing.** One directory lookup per call recreates the hot key.
2. **Treating a hint as placement.** Measure real RTT and enforce jurisdiction separately.
3. **Mixing consistency contracts.** A lagging leader cannot decide a constraint over unseen writes.
4. **Trusting a timeout as a fence.** Require durable sealing or a fenced quorum commit path.
5. **Duplicating authority.** Forks, retries in another region and point-in-time restores can reissue inventory.
6. **Confusing addition with join.** Replayed increments double count unless encoded or deduplicated.
7. **Reclaiming an uncertain grant.** A lost reply can hide a successful transfer.
8. **Equating recent delivery with fresh data.** Check all required prefixes, including silent writers.
9. **Ignoring replication overhead.** Empty RPCs, row writes, retained logs and active timers can dominate costs.
10. **Treating a benchmark as a safety proof.** Check client-visible histories under failures and measure on the actual host.
