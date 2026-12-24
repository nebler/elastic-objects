# Prior art map: a "third primitive" beside Workers and Durable Objects, built on Blood

Research date: 2026-12-24. Budget: 13 web runs. **Source tags:** [V] means I fetched or searched for it this session. [M] means it comes from my background knowledge and I did not re-check it this session. The URLs on [M] items are the canonical pages, not ones I visited.

---

## 1. Blood: claimed vs. shipped (what the docs actually say)

Sources [V]: https://github.com/anomalyco/blood (README), https://github.com/anomalyco/blood/wiki, https://github.com/anomalyco/blood/blob/dev/docs/guide/README.md, https://github.com/anomalyco/blood/blob/dev/docs/guide/effects.md, https://github.com/anomalyco/blood/blob/dev/docs/guide/concurrency.md

- **Status.** "Early pre-alpha, will change a lot, no backward compatibility before 1.0." The README says the ownership checker "has known gaps" and the crypto/TLS is unaudited. The repo says full compiler and stdlib source "drops next week"; I could not confirm it has dropped. Outside PRs are not accepted. Five CLI tools (bgrep, bfd, bawk, ...) are said to be live.
- **"Typed effects" as documented today are statically wired capability services, not resumable algebraic handlers.** This matters most for this whole exercise.
  - Functions declare `needs { std.sys.Fs }` and `fails { E }`. Roots (`main` and tests) wire implementations with `provide { Layer } { .. }`.
  - "The compiler resolves service calls at compile time." Diagnostics such as `missing_provider`, `ambiguous_provider` and `provider_cycle` show the checking is static.
  - Layers can wrap other layers (`layer S.Wrap: S needs { S }`) and can hold state.
  - Errors are `try`/`catch`. Nothing in the guide mentions resume, continuations, multi-shot handlers or effect-row polymorphism.
  - So: an effect row gives you a **static, checked list of every ambient authority a function touches**, plus swappable implementations. It does **not**, as documented, give first-class continuations you can capture and ship to another machine.
- **Determinism is real and shipped, for tests.**
  - `std.tasks.Tasks.Deterministic` runs on fibers under `blood test --engine vm`, and `std.tasks.SimClock` gives virtual time.
  - Seeded property tests with shrinking and `--replay` are shipped, and so is model checking via `pkg/verify`.
  - Clock and Fs are services with fake layers (`Clock.Fixed`, `MemFs`), so nondeterminism flows only through named services.
- **Ownership and value semantics.**
  - Ownership is checked at compile time, with no GC and no lifetime parameters. There are `mut`/`move` at call sites, linear types, views, and a "clone ladder".
  - Cross-task values must be `std.Portable`. Shared state must be `Shareable` (`Mutex`, `Atomic`, `Shared<T>`).
  - `Channel<T>` requires `T: std.Portable`, and the channel itself is linear. Structured concurrency (`scope`, `all`, `race`, cancellation tokens) is shipped.
  - The README never explains "value semantics" in prose. The `Portable` marker is the nearest concrete hook for "this value can cross a boundary".
- **Wasm.** Wasm is a compile target, and the README claims modules about 25-27% smaller than Rust after gzip. On wasm32, `PoolTasks` runs inline with width 1, so there is no wasm threading.
- **Serialization.** `@derive(std.Json | sql.Row | http.Api)`. Format packages cover cbor, msgpack, proto, toml, yaml and csv. There is no documented derived binary snapshot of arbitrary state, though `Portable` plus derives makes one plausible.
- **Refinement types.** They appear only as a repo topic tag. I found no docs for them.
- **Distribution or actors.** Not mentioned anywhere I could read.

**What this buys, honestly:**

| Property | Strength today | What it enables for distribution |
|---|---|---|
| Static effect rows (`needs`) | Shipped | The compiler knows exactly whether a method touches Clock, Random, Net or Storage. The runtime can classify code as pure / deterministic / needs-coordination / needs-IO **without a sandbox guess**. Gives capability isolation: a module cannot reach an undeclared authority. |
| Deterministic task engine and SimClock | Shipped (VM/test) | Replay-based replication and migration become plausible, *if* the deterministic engine can be made the production engine for a class of code. |
| Linear ownership with `Portable` | Shipped, with gaps | No aliasing across boundaries: a state value is a self-contained tree, so a snapshot is a straight copy (no pointer graph, no GC heap). Linear handles stop a "moved" object from being used in two places at once. |
| Wasm target | Shipped (single-thread) | Portable code with a uniform memory image. The linear-memory snapshot can be moved between hosts (Golem and the Wasm migration papers do this). |
| Resumable handlers / continuations | **Not documented** | Shipping a suspended computation mid-flight (Unison-style) would need the runtime or compiler to add this. On Wasm you could snapshot the whole instance instead. |
| Refinement types | **Not documented** | Could, in principle, prove algebraic laws (commutativity, monotonicity) of state ops. Today this is speculative. |

---

## 2. Durable Objects: limits and how people shard

Sources [V]:

- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects
- https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/
- https://developers.cloudflare.com/reference-architecture/diagrams/storage/durable-object-control-data-plane-pattern/
- community helpers: https://www.npmjs.com/package/do-counter-sharding and https://app.unpkg.com/durable-utils@0.3.5/files/do-sharding.d.ts

**Limits.** Each object is single-threaded with a **soft limit of about 1,000 req/s**, and returns "overloaded" when its queue backs up. CPU per request is 30 s by default, configurable to 5 min, and the timer resets per request or WebSocket message. SQLite-backed storage is 10 GB per object (Paid plan). Rows and values max out at 8 MB. Each request may hold 6 simultaneous outbound connections. A namespace can hold unlimited objects.

**Location** [M]. An object lives in one place: it is placed near its first requester, with optional jurisdiction or location hints, and it does not migrate after creation in the normal path.

**How people split today.** They:

- size shards as `total rps / per-object rps`, using deterministic shard names (`counter-<hash(k) mod N>`);
- put a stateless Worker in front as router;
- run a control-plane/data-plane split (one coordinator DO and many data DOs);
- use a coordinator DO or an external store for aggregation;
- for counters, shard writes N ways and sum the shards on read.

Cloudflare's own guidance warns:

> Avoid splitting a hot Durable Object without considering upstream connections, hot keys, or cross-object transactions. Avoid changing shard assignments without a plan for existing state and in-flight requests.

In other words, resharding is manual and dangerous, and the platform offers no primitive for it.

---

## 3. Prior art, one paragraph each

**Orleans virtual actors** [M] (https://learn.microsoft.com/dotnet/orleans/, Bernstein et al. "Orleans: Distributed Virtual Actors", MSR-TR-2014-41)
- Grains are activated on demand, with location transparency and automatic placement.
- `[StatelessWorker]` grains can have many activations per silo for throughput, but they hold no shared authoritative state; the programmer decides which logic is safe to multiply.
- `[Reentrant]` / `[AlwaysInterleave]` relax the single-thread rule.
- There is **no automatic splitting of a stateful grain**. The usual fixes are hot-grain fan-out patterns and aggregation trees.
- Placement and rebalancing (activation repartitioning, added around Orleans 8–9) move whole grains, not parts of grains.

**Akka Cluster Sharding** [M] (https://doc.akka.io/docs/akka/current/typed/cluster-sharding.html)
- Entities are hashed into a fixed number of shards, and the shard is the unit of rebalancing; remember-entities and passivation are supported.
- The same idea as Flink key-groups: pick a fixed fine-grained partition count, then move partitions. A single entity is never split.
- Akka "Distributed Data" provides CRDTs as a separate, eventually consistent primitive.

**Ray actors and tasks** [M] (https://docs.ray.io/)
- Stateless remote tasks and stateful actors, with a distributed object store and lineage-based reconstruction for tasks.
- Actors are single-location. Throughput comes from many actors or actor pools, chosen by hand.
- The useful idea: **immutable objects in a shared store plus futures** make data movement explicit and cheap.

**Temporal** [M] (https://docs.temporal.io/)
- Durable execution through deterministic replay of workflow code against an event history. Nondeterminism must go through activities and SDK APIs, and it is enforced by convention and runtime checks, not types.
- The pain points are replay-determinism bugs and history size limits; "continue-as-new" is the workaround for history limits.
- **This is the clearest place where a static effect row is a direct improvement**: a compiler that rejects Clock/Random/Net outside a declared effect would make replay determinism a type error rather than a production incident.

**Restate** [M] (https://restate.dev/, https://docs.restate.dev/)
- Durable execution via a journal. It has **Virtual Objects**: keyed, single-writer per key, with K/V state and exclusive handlers plus concurrent "shared" read-only handlers.
- This is very close to the DO model with durable RPC, and it already has the *exclusive vs. shared handler* split.
- Partitioned log underneath. Still one writer per key.

**Golem Cloud** [V] (https://deploy-preview-3590--golemcloud.netlify.app/blog/unveiling-golem-cloud, https://www.infoq.com/news/2023/08/unveiling-golem-cloud-wasm)
- Durable Wasm-component workers. An oplog of side-effect results allows replay-based recovery and upgrades, and the oplog is searchable (Golem 1.1).
- Licensed BUSL-1.1, moving to Apache 2. It specialized toward AI agents from May 2025 and the cloud is still in developer preview.
- [M] Golem has worker forking at an oplog index. I could not verify this in this session.
- This is the **closest existing system to "Blood on Wasm with durable effects"**: Golem gets durability by intercepting WASI host calls, which is a coarse, untyped effect boundary.

**Cloudflare Workflows** [M] (https://developers.cloudflare.com/workflows/)
- Step-based durable execution on Workers and DOs: each `step.do` result is memoized and steps retry.
- Step granularity is explicit and the code between steps must be deterministic by convention.

**Lunatic** [M] (https://github.com/lunatic-solutions/lunatic)
- Erlang-style processes as Wasm instances, with per-process heaps and distributed nodes, and the ability to spawn a process on a remote node.
- Its claim of process migration was largely aspirational. The project went quiet around 2023–24.
- It shows that Wasm instances make processes cheap and isolated, and that moving a process across nodes is straightforward when the heap is a Wasm linear memory.

**Erlang/OTP** [M]
- Share-nothing processes with copied messages (value semantics at the message boundary), location-transparent pids, hot code load, and supervision. Erlang does not migrate live processes; distribution is spawn-remote plus message passing.
- **Key lesson:** copy semantics for messages is what makes distribution transparent, and Blood's `Portable` channel constraint is the same discipline.

**Unison** [V, partial] (https://linen.futureofcoding.org/t/8404480/https-www-unison-cloud-unison-cloud-is-looking-for-beta-user, https://www.unison-lang.org/, [M] https://www.unison.cloud/)
- `Remote` is an ability (an algebraic effect). `Remote.forkAt location computation` ships a computation by content hash, which works because code is content-addressed and missing dependencies sync on demand.
- Unison Cloud provides managed nodes, with [M] durable storage (`Storage` ability, typed tables) and daemons/services.
- **This is the strongest prior art for "effects as the distribution API."** It relies on resumable handlers and content-addressed code, neither of which Blood documents.

**Koka, OCaml 5, "effects as capabilities"** [M] (https://koka-lang.github.io/, https://ocaml.org/manual/5.0/effects.html; Brachthäuser et al. "Effects as Capabilities" OOPSLA 2020 / Effekt https://effekt-lang.org/)
- Koka has row-polymorphic effects compiled with evidence passing.
- OCaml 5 has untyped one-shot effect handlers used for schedulers (Eio).
- Effekt treats effects as second-class capabilities, which gives effect safety without row variables.
- **Blood's `needs`/`provide` looks closest to the Effekt / capability-passing end of the spectrum** (static wiring, lexically provided), not to Koka's resumable handlers.
- Research on distributing handlers exists (Ahman & Pretnar's asynchronous effects, arXiv 2003.02110 / 2307.13795 [V]) but has not been productized.

**CALM theorem, Bloom, Hydro/Hydroflow, Anna** [V, partial] (https://sky.cs.berkeley.edu/project/hydro/, https://arxiv.org/pdf/2305.14614, https://2023.splashcon.org/details/splash-2023-oopsla/112/Hydroflow-A-Compiler-Target-for-Fast-Correct-Distributed-Programs; [M] Hellerstein & Alvaro "Keeping CALM" CACM 2020; Anna KVS, Wu et al. ICDE 2018)
- CALM: monotone programs have consistent coordination-free implementations; only non-monotone steps (negation, aggregation thresholds, deletion) need coordination.
- Bloom made this a language property.
- Hydroflow (OOPSLA 2023) is a Rust dataflow runtime over a semilattice IR. Hydro's agenda is *automatically* decoupling and partitioning programs ("determine how its inputs can be safely partitioned"), and the SIGMOD 2024 query-rewrites paper does this for protocols such as Paxos.
- Anna is a lattice-based KVS that scales hot keys by **selective replication** and merges replicas by lattice join.
- **This is the theoretical core of an "auto-splittable object."** The gap is that Hydro targets a dataflow DSL inside Rust, not a general-purpose language's ordinary methods.

**CRDTs** [M] (Shapiro et al. 2011; Automerge, Yjs; Riak DT; Akka Distributed Data; Kleppmann's work; "Mergeable Replicated Data Types", Kaki et al. OOPSLA 2019)
- These make replicated state mergeable. MRDTs derive merges for ordinary data types via relational abstraction.
- Production CRDTs are libraries: the programmer opts into a CRDT type and loses invariants that need coordination (for example, balance ≥ 0).
- Hybrid approaches can decide which ops need coordination: RedBlue consistency (Li et al. OSDI 2012), Indigo / "explicit consistency" (Balegas et al. EuroSys 2015), and CISE logic.

**Calvin, deterministic databases, FoundationDB simulation** [M] (Thomson et al. SIGMOD 2012; https://apple.github.io/foundationdb/testing.html)
- Calvin fixes a global order of transactions with a sequencer, and then deterministic execution means replicas agree without 2PC.
- FoundationDB's deterministic simulation (Flow actors, simulated network, disk and clock) is the gold standard for testing; Blood's `Tasks.Deterministic` and `SimClock` are this idea in the type system.
- Antithesis productized the approach as deterministic hypervisors.

**Styx (2025) and Stateflow** [V] (https://dl.acm.org/doi/10.1145/3725363, https://arxiv.org/pdf/2512.17429, https://vldb.org/cidrdb/papers/2025/p25-psarakis.pdf, https://pmc.ncbi.nlm.nih.gov/articles/PMC13282324/)
- Transactional stateful functions on streaming dataflows: serializable multi-entity transactions with exactly-once semantics, using a Calvin/Aria-style deterministic protocol (SIGMOD 2025).
- Stateflow compiles an OO entity model to the dataflow.
- A companion paper does state migration for elastic scaling, and notes that the hash partitioner causes heavy data movement on rescale.
- **This is the closest academic answer to "DOs that scale past one object and still support transactions."**

**Dataflow: Naiad, timely/differential dataflow** [M] (Murray et al. SOSP 2013; https://github.com/TimelyDataflow/differential-dataflow; Materialize)
- Incremental computation over partitioned collections, with logical timestamps for progress tracking.
- Scaling comes from data-parallel operators keyed by hash, and state lives in arrangements.
- It shows how to make *derived* state (views and aggregates) scale with no single owner.

**Flink key groups and elastic hash ranges** [M] (https://flink.apache.org/; Carbone et al. VLDB 2017; Bigtable/Spanner/CockroachDB range splits)
- Flink hashes keys into a fixed number of key-groups (max parallelism), so rescaling reassigns whole key-groups from a snapshot.
- Range-partitioned stores split hot ranges automatically by load (CockroachDB load-based splitting).
- All of these split a *keyspace*, never one key's state, so a single hot key stays hot. Anna and CRDTs are the only systems that split a single key, and they can do it only because merging is defined.

**Snapshot and forkable VMs** [M] (Firecracker snapshots https://github.com/firecracker-microvm/firecracker/blob/main/docs/snapshotting/snapshot-support.md; SEUSS, Cadden et al. EuroSys 2020; Faasm/Faaslets, Shillaker & Pietzuch ATC 2020; [V] Wasm migration: https://arxiv.org/pdf/2611.27225, https://www.llvm.org/devmtg/2025-06/slides/lightning-talk/tamura-webassembly.pdf, GoldFish https://arxiv.org/html/2412.02867v1)
- Approaches seen across these:
  - Firecracker restores snapshotted microVMs in roughly ms.
  - SEUSS forks unikernel snapshots for fast cold starts.
  - Faasm runs Wasm functions sharing memory regions inside one process, plus a two-tier state store.
  - Recent Wasm work checkpoints and live-migrates compiled Wasm across hosts. Wanco does this with an AOT compiler that instruments binaries for C/R.
- The limitation everywhere is that **whole-instance snapshots are untyped blobs**: you can copy or fork them but not merge, partition or diff them semantically.

**Other recent systems (2024–2026)** [M]
- Rivet Actors (open-source, DO-like actors).
- Cloudflare's own additions:
  - SQLite-in-DO (2024).
  - D1 read replication via the Sessions API (2025). I have not verified whether DO read replicas exist.
  - Containers bound to DOs (2025).
- Netherite (Durable Functions on partitioned logs, VLDB 2022).
- Boki (shared logs for serverless, SOSP 2021).
- Hydro "Hydroflow+/Hydro" 2024–25 (typed staged Rust for distributed programs, with locations in types).
- **None of these offer an automatically splittable single object.**

---

## 4. Gap analysis

1. **Nobody splits one hot key's state automatically, except where the state is a lattice or CRDT.** Anna does it for KV lattices. Orleans, Akka, Restate, DOs, Flink and Cockroach split keyspaces, not keys. Making the *programmer's ordinary object* splittable requires knowing, per method, whether it commutes or is monotone.
2. **Systems discover nondeterminism at runtime or by convention.** Temporal, Workflows and Golem all rely on SDK discipline or host-call interception. None has a *compiler-checked* boundary that proves a handler is replayable.
   - Blood's static `needs` rows plus `Tasks.Deterministic` are that boundary. This is Blood's most concrete, already shipped edge.
3. **Snapshots are untyped.** Firecracker, Wasm C/R and Golem move opaque memory images. With value semantics, linear ownership and `Portable`, a Blood object's state is a typed, alias-free tree that can be diffed, partitioned by key, merged and schema-upgraded. Nothing in production pairs typed state images with migration.
4. **The "which ops need coordination" analysis has never shipped in a general-purpose language.** Hydro does it in a DSL, Indigo and RedBlue do it in research prototypes, and Bloom was a research language. A type and effect system that tags methods (`needs { Coordinate }` versus lattice-only updates) could make it a type error to write a non-monotone op without paying for coordination.
5. **Code mobility with capability safety.** Unison ships code by hash but relies on handlers. Wasm makes code portable, but host capabilities are coarse (WASI).
   - An explicit effect row could become a **placement constraint**: run this closure wherever its `needs` can be satisfied, for example next to the storage shard it touches. I found no platform that places compute from a static effect signature.
6. **Hot-object relief today is manual and dangerous** (Cloudflare's own warnings). There is no platform primitive for "split this object by key and keep in-flight requests correct".

---

## 5. Candidate "third primitives"

Each candidate below lists, in order: its definition, why Blood fits, its scaling model, its hardest open problem, its closest prior art, and a candid verdict.

### A. Lattice Objects: auto-splitting objects by CALM classification (strongest candidate)

**Definition.** A Durable-Object-like named entity whose state type has a declared merge (join). Lattice-only methods run on any number of replicas at any location. Methods that declare `needs { Coordinate }` run on one elected primary, or only after a sealed epoch.

**Why Blood fits.**
- The compiler already knows each method's effect row, so the runtime can classify methods statically: lattice-only handlers can be replicated and coordinating ones cannot.
- With value semantics, a replica fork is a cheap copy of an alias-free state tree, and merge is a pure function over two values.
- Refinement types, if they land, could check the merge laws: associativity, commutativity, idempotence.
- `pkg/verify` model checking and property tests (shipped) can already check those laws by testing, which is a pragmatic stand-in.

**Scaling model.**
- Under load, the platform clones the object to N edge locations and routes writes to the nearest replica. Replicas gossip and join.
- Reads are local, possibly stale. Reads that need a threshold or negation (non-monotone) escalate to the primary, or wait for an epoch seal.
- When load falls, replicas fold back by join. There is no manual shard math.

**Hardest open problem.**
- Most real objects mix monotone and non-monotone logic: inventory can't go below zero, uniqueness constraints, deletes.
- You need an Indigo-style "invariant-preserving reservation" (escrow / bounded counters) to keep hot paths coordination-free. Designing a *usable* type-level API for that is the research problem.
- Also needed: how a monotone method may read state at all, since reading a non-monotone property of it is a coordination point.

**Closest prior art.** Anna (hot-key replication by lattice join), Hydro/Bloom (CALM analysis), CRDTs and MRDTs, Indigo and RedBlue, Orleans `[StatelessWorker]` (manual version).

**Verdict.** The theory is done. **The productization is not.** No DO-class platform auto-splits user objects using compile-time effect classification. This is the most novel candidate and fits Blood well.

### B. Replayable Objects: deterministic log-replicated objects (Calvin as a primitive)

**Definition.** A named object with two separated parts:
- A cheap global **sequencer** that only orders and batches input messages.
- The object's **execution**, which is deterministic and so can run on any number of replicas in any regions, as a read replica, hot standby or migration target.

**Why Blood fits.**
- Handlers are type-checked to be deterministic: their `needs` row may contain only `Store` and a logged `Clock`/`Random`; anything else is a compile error.
- `Tasks.Deterministic` and `SimClock` already exist, as a test engine.
- Replay never diverges, and migrating an object is "start a replica, catch up on the log, flip the leader".
- This removes Temporal-class nondeterminism bugs by construction.

**Scaling model.**
- Reads scale out across replicas everywhere.
- Writes are bounded by the sequencer's ordering throughput. That is much higher than the execution throughput of one DO, since ordering is just an append and batching amortizes it, but a single object's *execution* is still serial.
- Multi-object deterministic transactions (Calvin, Styx) let you shard state and keep atomicity.

**Hardest open problem.**
- Making the deterministic engine the *production* engine: today it is VM/test-only and inline on native.
- Bounding log length: you need snapshots, which value semantics helps with.
- Global sequencing latency for geo-distributed writers.

**Closest prior art.** Calvin, FoundationDB, Styx/Stateflow (SIGMOD 2025), Restate (journal-based), Temporal (replay), Golem (oplog).

**Verdict.** Largely **done in databases and durable execution.** Blood's contribution would be *compile-time* proof of replay-safety, plus typed snapshots. Lower novelty, high practicality, and probably the easiest to build first.

### C. Keyed Fields / Splittable Objects: the object splits its own keyspace

**Definition.** An object whose state is declared as `Map<K, V>` partitions (`state accounts: Split<UserId, Account>`). Each method's effect row names the key slice it touches (`needs { Slice(k) }`). The platform splits the object into range or hash tablets on load and runs each method on the tablet that owns its key. Methods that touch many keys run as deterministic multi-tablet transactions (see B).

**Why Blood fits.**
- Effect rows make *key locality* a checked signature rather than a guess.
- Linear ownership guarantees a method holding `Slice(k)` cannot smuggle a reference to another key's data.
- Value semantics makes moving a tablet a copy of typed values rather than raw bytes: you can split a running tablet by moving half its keys with a typed diff.

**Scaling model.**
- Elastic range splitting, CockroachDB/Bigtable-style, but with user code co-located with each tablet.
- One logical object, many physical tablets, with automatic split and merge on load.
- It never needs the DO "N shards plus router Worker" boilerplate.

**Hardest open problem.**
- A single hot *key* is still hot, so combine with A for lattice-typed values.
- Iteration and aggregation across tablets need either scatter-gather or maintained views (differential dataflow).
- Expressing `Slice(k)` with a value-dependent key needs dependent or refinement types, or a restricted form such as "the key is the first parameter".

**Closest prior art.** Spanner/CockroachDB range splits, Flink key-groups, Akka Cluster Sharding, Orleans grain-per-key. Hydro's partitioning analysis infers the same thing.

**Verdict.** The *mechanism* is well known. The *ergonomics* are new: one object you write once and the platform splits safely, because the types prove key locality. Moderate novelty.

### D. Effect-Placed Closures: compute that moves to the capabilities it needs

**Definition.** A `Portable` closure whose `needs` row is the *placement specification*. A distributed `scope { fork ... }` sends each forked task to wherever its required services live: the storage shard for `Slice(k)`, the GPU pool for `Accel`, the user's region for `Jurisdiction(EU)`. The result comes back through structured concurrency.

**Why Blood fits.**
- Structured concurrency is already shipped (scope, all, race, cancellation).
- `Portable` constrains what may cross the boundary, and wasm is the code-shipping format.
- Static `needs` rows give the scheduler a complete, checked list of required authority.
- Capability isolation holds by construction: the remote node can provide only what the row lists.

**Scaling model.**
- Function shipping rather than data shipping.
- Many short, stateless-ish tasks run next to state. This is a Worker that knows where to run, with automatic fan-out across shards. It also complements C: methods that span tablets become trees of forks placed at each tablet.

**Hardest open problem.**
- Blood does not document resumable continuations, so this works only for *whole closures* forked at task boundaries, not for migrating a suspended computation mid-flight.
- Code identity and versioning across nodes: Unison solves this with content hashes, and Blood would need an equivalent.
- Cancellation and failure semantics across the network: does `race` cancel a remote task?

**Closest prior art.** Unison `Remote.forkAt`, Ray tasks, Erlang `spawn(Node, F)`, Lunatic, Cloudflare Smart Placement (per-Worker, heuristic).

**Verdict.** Unison has done the core idea, with handlers. The **new part is placement derived from a static effect row, plus capability-safe remote provision.** It is a good companion to A or C, not a standalone primitive.

### E. Forkable Timelines: cheap copy-on-write branching of object state (speculative and multi-tenant scale)

**Definition.** An operation `fork(object, at: version)` that creates an independent, cheap COW child of an object's typed state and log, for what-if, preview, test-in-prod, per-tenant templates and AI-agent sandboxes. An optional `merge` folds the child back if the state is a lattice (see A) or has a three-way merge.

**Why Blood fits.**
- Value semantics and alias-free state let a fork share structure persistently without copying.
- A deterministic replay log means forking at any past version is replay up to that version.
- Effect rows make a child's external side effects interceptable: provide `Net.Recorded` or `Net.Denied` in the fork.

**Scaling model.** Horizontal by *branching* rather than by partitioning. It scales "one object, many independent futures" workloads: previews, A/B experiments, simulation, many agents exploring one state.

**Hardest open problem.** Merge semantics for non-lattice state. Storage garbage collection of shared structure. It doesn't relieve one hot *live* object.

**Closest prior art.** Golem worker forking [M, unverified], Neon/Dolt/Xata database branching, Firecracker/SEUSS snapshot forking, git-like DBs.

**Verdict.** Mostly **done** at the DB or VM level. The typed, effect-sandboxed fork is incremental. It doesn't solve the stated pain (a hot object), so treat it as a secondary feature.

---

## 6. Recommendation

- **A (Lattice Objects) is the bet that is genuinely new and aimed at the user's pain.** It needs C (key-splitting) underneath for non-lattice state and B (deterministic replay) for migration and replication.
- **B is the cheapest win** and the most defensible near-term use of what Blood ships today: static `needs` rows plus `Tasks.Deterministic`.
- **Caveat:** several stronger designs (live migration of suspended computations, Unison-style mobile continuations) depend on Blood having resumable handlers. Its docs show capability-style static services instead. Re-check once the compiler source is public.
