# Platform review (V2): could this become a platform?

Commit `ef58425`, reviewed 2026-12-24. Existing code was not changed. Probes: [`platform-probes/`](platform-probes/), with raw output in `sim-results.txt` and `worker-results.txt`.

Labels: **sim** is the real core on the virtual clock. **workerd** is local workerd on a busy laptop. **arithmetic** is list prices times counts. **Judgment** is my opinion. Nothing was deployed.

## Verdict

**Prototype.** The replication protocol is good. The platform around it mostly does not exist yet.

| Level | Meaning | Distance |
|---|---|---|
| **Prototype** (now) | One object, one code version, trusted callers, a few routers | – |
| **Library-ready** | A team can run many objects, deploy new code and debug them | About 2 months for a small team: identity, versioning, sleep, routing, deadlines, telemetry, then a real deployment |
| **Platform-ready** | Strangers' code, SLAs, region failover, billing | 6+ months, and it needs work inside an engine. This library cannot get there alone |

- **Can someone build a product on it?** A demo or a supervised one-off event, yes. A product with many objects and regular deploys, no.
- **Can it become a platform feature?** The *semantics* can: method classes, escrow, fenced handoff. The *code* mostly should not. An engine would replace the directory, gossip transport, journal and handoff.

What is strong: 52 sim and 4 workerd tests pass, the output gate covers every message in one place, and steady-state overhead is close to zero. Safety under crashes and lost messages is well tested. The problems below are in areas those tests do not look at.

## Findings

### Critical

**P1. A rolling deploy can silently delete acknowledged writes.** (sim, `skewCheckpoint`)
- I added a field to the state and upgraded a copy before its leader. The new `join` handled missing fields correctly.
- 100 writes to the new field were acknowledged. After the rollout finished, **0 of 100 remained**.
- Cause: the old leader runs the old `join`, which ignores the unknown field, and still acknowledges the delta (`leader.ts:472`, `copy.ts:303`). The raw delta survives in the log only until the next checkpoint (`journal.ts:176-179`).
- If the author forgets to handle the missing field, every new-field write on the upgraded copy fails (100 of 100, `skewNaive`).
- No message, journal row or topology carries a code or schema version.
- Mixed versions are normal on Cloudflare. Gradual deployments [assign a version per object](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/), and code updates are [deferred by default for up to 300 s](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) while an object stays awake. An elastic leader always stays awake.
- A new router with an old leader gets `unknown op`, and every such call also forces a directory lookup: 201 lookups for 200 calls (`skewUnknownOp`, `client.ts:108-109`).

**P2. There is no object identity or safe creation.** (sim, `identity`)
- The object's name is the *class* name (`client.ts:34-36`), so one definition means one object. `{...def, name: key}` works on Durable Objects by accident. On Rivet it throws, because the adapter looks the definition up by that name (`rivet.ts:158`). A `/` in the name breaks parsing (`node.ts:159-163`).
- A first call fails with "object not initialised". The only way to create an object is `reset`, which also *wipes* it (`directory.ts:72-101`). Two isolates that both create it lazily lose data: 10 sales became 0.
- `config.home` is part of the directory's name. Changing it in a deploy makes every existing object unreachable.
- There is no delete and no list. Looking up 50 names that do not exist left **50 new SQLite databases** on disk (workerd, 320 → 370 files; `do.ts:141`).

**P3. Idle objects never sleep.** (confirmed, sim and workerd)
- The leader sets a 50 ms tick at start (`leader.ts:289`, also 232 and 866) and never clears it while it leads. The host re-arms a 5 s alarm (`do.ts:114`, `160`).
- Workerd, after 25 s with no traffic: the plain object and the directory had been rebuilt, but the leader was still the same instance.
- 1,000 idle elastic objects ran about 15,000–17,000 ticks/s and used **22–25% of a core**. 1,000 idle plain objects used about 0%. (One earlier run without a tick counter showed 3.7%, so CPU is rough.)
- Cost: $4.15 duration plus $0.60 alarms = **$4.74 per object-month**. A million cost **$4.7M a month** and make 200,000 alarm calls/s.

**P4. Any holder of the internal interface can destroy or rob an object.** (sim, `oneRetire`, `forgedBorrow`)
- One `retire` message to a leader stops the object for good. All ops failed a minute later and after a restart. Only a data-wiping `reset` revives it (`leader.ts:294-303`).
- 19 forged `borrow` messages took **99,896 of 100,000** units (`leader.ts:503-529`).
- `handle(name, method, args)` checks no caller, and trusts the caller for the node's own name (`do.ts:138-142`). On Cloudflare a binding protects it, so this is a risk from co-deployed code. On Rivet, any client that reaches the gateway can do it (`rivet.ts:207`).

### High

**P5. The router cache does not protect the directory.** (sim, `directoryLoad`)

| Worker isolates | ops/s each | total ops/s | directory requests/s | lookups per op |
|---|---|---|---|---|
| 200 | 1 | 200 | 200 | **1.00** |
| 1,000 | 1 | 1,000 | 1,000 | **1.00** |
| 200 | 10 | 2,000 | 680 | 0.34 |
| 500 | 10 | 5,000 | 1,700 | 0.34 |

- With a 200 ms cache, an isolate below about 5 ops/s per object never gets a hit. The directory then sees *every op*, so the design inherits the 1,000 requests/s soft limit it was meant to escape. The "200 isolates" figure in positioning.md is right for busy isolates and too generous about quiet ones.
- The simulator hides this, because the directory has no capacity model: only leaders and copies use `VirtualCpu`. Published throughput numbers also use between one and five routers. **I would not quote the ≥16,000 ops/s figure until this is modelled.**
- Local workerd served about 8,000–10,000 lookups/s from one directory, so the real ceiling may be above the soft limit. It needs a deployed measurement.
- The directory is a single point of failure *per object*, not globally. With it down, warm isolates served 100% of reads and new isolates **0%** (`directoryDown`).

**P6. One unresponsive region freezes the control plane.** (sim, `hungSpawn`)
- When a new asia copy never answered `init`, busy eu got no copy in 20 s, and an operator's `moveLeader` never finished. The healthy run did both.
- Spawn, retire, handoff and audit share one lock (`leader.ts:566-570`, `608`), and `Net.call` has no deadline (`node.ts:7-9`). Retries only cover calls that *fail*. This is broader than B4, which covers purchases.

**P7. Bad input can drain stock.** (sim, `throwingEscrow`)
- `spendEscrow(req, share.take(n))` removes the units before running user code (`copy.ts:217`, `leader.ts:362-364`). If that code throws, the units are gone.
- 200 `buy` calls with `null` arguments produced 0 sales and used up all **200 units**. The next honest buyer was told "sold out". The demo is safe only because it converts the user id to a string first.
- Values the journal cannot encode restart the leader and fail neighbours' ops: 10 bad calls caused 10 restarts and 10 failed honest calls (`poisonState`).

**P8. Defaults are demo defaults.** (workerd, `/defaults`)
- With no options, the runtime *adds fake latency*: 88 ms p50 for an eu read and about 163 ms for an asia write, on one laptop (`regions.ts:54`). It also sleeps 1 ms per op, caps each node at 1,000 ops/s (`node.ts:76`), and ignores location hints (`node.ts:91`). The README hosting example passes `scale: 1`.
- With the per-op delay off, copies report no load at all, so in-region scaling stops (`copy.ts:283`, `policy.ts:56-57`).

**P9. Operators are blind.**
- `runtime/src` has no log line, metrics hook or request id. It has about 26 places that catch an error and drop it, including every failed tick (`do.ts:125`).
- Copies have no `stats` method. The leader keeps the last 200 events, and flushes them only with checkpoints.
- The router's latency window trims only when `stats()` is called or at 200,000 samples (`events.ts`). Each busy router can therefore hold about **18 MB** (`routerMemory`). Seven busy objects in one 128 MB isolate would exhaust it.

**P10. No region failover, and the current directory cannot support one.** (sim, `directoryFence`)
- The directory orders topologies by epoch and version, not by who leads (`directory.ts:61-69`). A message from a sealed leader in the same epoch, with a higher version, was accepted, and routers were sent back to it.
- This is not reachable today, because sealed leaders do not publish and the host guarantees one live instance. It becomes split brain as soon as someone adds automatic takeover.

### Medium

- **P11. Dead nodes keep their storage forever.** 20 leader moves left 22 dead nodes holding 606 KB, against 193 KB live (`tombstones`). Tombstoning rewrites the checkpoint but not the old log rows, and nothing calls `deleteAll`.
- **P12. The state must fit in one message.** Spawn, handoff and audit send it whole (`leader.ts:622`, `699`, `737`).
- **P13. Backpressure has holes.** The leader ignores a "queue full" answer for gossip and borrows (`leader.ts:471`, `508`). The router ignores Cloudflare's `overloaded` and `retryable` error flags.
- **P14. A kill switch exists, but only by accident.** Setting `spawnOpsPerSec` and `leaderMinOpsPerSec` very high retired all 3 copies within 10 s, with no failed ops and no lost units (`killSwitch`). It needs a config rollout and applies to every object. It leaves a leader plus a directory, not a plain object.

## 1. Host interface

`createNode(name, deps)` is the right *place* to cut: the core never imports Cloudflare. `Deps` is not yet the right *contract*. The core is portable in safety, given a host with single activation and atomic durable writes. It is not portable in operations.

**The 12 leaks on the Rivet page all check out against the code.** Two are worse than stated: leak 5 (deadlines, see P6) and leak 10 (authentication, see P4). I checked them by reading and with simulator probes. I did not rerun the Rivet suite. The list misses these:

| # | Missing leak | Evidence |
|---|---|---|
| 13 | Object identity and definition lookup | P2 |
| 14 | Code and schema version of the peer | P1 |
| 15 | Placement configuration baked into names | `config.home` in P2 |
| 16 | Create-if-absent, delete, list | P2, P11 |
| 17 | Telemetry sink | P9 |
| 18 | Tenant and usage accounting | nothing in `OpRequest` |

**Minimal interface I would build:**

```ts
interface Host {
  self: { object: { tenant: string; cls: string; id: string }; role: Role; node: string;
          region: Region;            // measured, not requested
          activation: bigint };      // fencing token
  call(to: NodeRef, msg: Envelope, o: { deadline: number; signal?: AbortSignal }): Promise<Reply>;
       // throws NetError { ran: "no" | "maybe"; reason: "overloaded" | "unreachable" | "no-capacity"; retryAfterMs? }
  storage: { read(keys: string[]): Promise<Row[]>;
             commit(rows: Rows): Promise<void>;   // atomic, durable on return, rejects a stale activation
             deleteAll(): Promise<void> };
  wakeAt(t: number | null): Promise<void>;        // durable; the only thing an idle node may hold
  timer(ms: number, f: () => void): Cancel;       // in memory; the host may drop it on sleep
  place(ref: NodeRef, r: Region): Promise<{ region: Region }>;
  destroy(ref: NodeRef): Promise<void>;
  load(): { utilization: number; queueMs: number };
  limits: { messageBytes: number; valueBytes: number };
  emit(e: TelemetryEvent): void;
  restart(reason: Error): void;
}
interface Envelope { protocol: number; schema: number; caller: VerifiedCaller; trace: string; opId?: string; body: unknown }
```

The host must *verify* `caller`; the sender must not simply claim it. Compared with the adapter's proposal, this adds identity, versions, verified callers, telemetry and `deleteAll`. It drops `keepResident`, because needing it is the bug in P3.

**What a native engine needs instead of a library:** a written protocol spec, the pure decision parts (`decide`, `Tokens`, method classes), and a conformance suite that any implementation can run. It would supply its own log shipping for copies, method routing in the gateway, leader moves by reschedule under the same name, and fencing at the storage layer.

## 2. Control plane

Local workerd, no injected latency or virtual CPU. Mean of 50 or 500 sequential calls, across runs:

| | Plain DO | Elastic |
|---|---|---|
| Create plus first write | 2.0–2.2 ms (excluding warm-up runs) | 7.1–8.1 ms |
| First read after a server restart | 1.3–1.6 ms | 5.6–6.1 ms |
| Steady read, cached route | 0.7–1.0 ms | 0.7–0.9 ms (one 3.4 ms outlier) |
| Steady read, new router each call | – | 1.5–4.1 ms |
| Steady write / exclusive op | 1.1–1.5 ms | 1.1–1.7 ms |

- Steady-state protocol cost is negligible. A cold start costs about **4×**, and the absolute gap here is only 4–6 ms.
- In production the gap is network trips, not milliseconds of code: router → directory, router → leader, then leader → directory again to confirm its epoch before serving (`leader.ts:234-251`). A client far from home pays the first two at full distance.
- **Fix:** route by a stable, computable name. Serve cold objects from the directory object itself, attach new topology to op replies, and serve a stale route while refreshing. Lookups then happen on change instead of on a timer.

## 3. Operability

| Need | Today | Required |
|---|---|---|
| Trace one request across copies | impossible | trace id and op id in every message |
| Debug a stuck object | `stats()` at the leader; `audit()` waits if the gate is closed | a read-only `inspect` on every node: gate, lock holder, pending calls, versions |
| Safe deploy | unsafe (P1) | version handshake, preserved unknown deltas, upgrade order, rollback tests |
| Overload | queue limit per node | deadlines, retry budgets, `retryAfter`, limits per tenant |
| Quotas | none | copies, state bytes, spawns per hour, op rate |
| Kill switch | accidental, global (P14) | per-object `freeze`, `collapse`, `pin region` |

## 4. Cost

Prices checked today on [Cloudflare's page](https://developers.cloudflare.com/durable-objects/platform/pricing/): requests $0.15/M, duration $12.50/M GB-s, rows written $1.00/M including each `setAlarm`, storage $0.20/GB-month. Counts come from `warmCost` (sim, 70% reads, 30% purchases, **one router**), and dollars are arithmetic for a 30-day month before included amounts.

| Load, sustained all month | Copies | RPC/s | Rows/s | Elastic | Plain DO, estimate |
|---|---|---|---|---|---|
| At rest | 0 | 0 | 0 (plus alarms) | **$4.74** | about $0 |
| Warm, 1.25 ops/s | 0 | 1.5 | 0.5 | about $6.60 | about $1.50 |
| Hot, 100 ops/s | 5 | 145 | 59 | about $237 | about $120 |
| Very hot, 1,000 ops/s | 5 | 1,049 | 344 | about $1,330 | about $1,170, at its limit |

- Plain assumes one uncoalesced row per write and continuous duration only at 100 ops/s and above.
- Group commit works: rows per op fall from 0.59 at 100 ops/s to 0.34 at 1,000.
- Each busy router adds about $1.30 a month in lookups at 3.4/s. 500 of them add about **$660**, more than the gossip. That is not in the table.

**What sleep needs:** (1) the leader stops ticking when it has no copies, no queued work and nothing to publish; (2) its unpublished topology and other debts become `wakeAt` deadlines; (3) copies drain and are destroyed on idle; (4) any message wakes the node; (5) demand meters decay by elapsed time, not per tick; (6) the cold directory and leader merge into one object. Target: no timers, no alarms, and one stored database per cold object.

## 5. Multi-tenancy and security

- Objects are isolated by Durable Object identity, which is sound. There is no tenant concept above that.
- User methods run inside the coordinating leader. A slow or looping method stops handoff, gossip and escrow for that object.
- **Abuse:** callers can claim any origin region (`client.ts:78`), which creates copies there and pulls the leader. RESULTS.md measured 7.5 spawns a minute from short bursts, and up to 10 leader moves a minute. Price a spawn by state size, budget moves, and derive origin from the edge.
- `reset`, `moveLeader` and `audit` sit on the same client as data calls. Split them into an admin client. `audit` also pauses the leader for up to 2 s per unresponsive copy.
- Usage must be recorded per tenant and object: ops, RPCs, rows, resident seconds, bytes shipped. None is today.

## 6. Failure domains

RESULTS.md found that cutting off the leader's region drops exclusive ops elsewhere to **0%**. The library cannot safely fix this by itself.

Safe failover needs all four:
1. **Data elsewhere.** The leader's journal lives only in its own storage. A quorum must hold each acknowledged exclusive op and the escrow bank *before* the reply.
2. **A term that is separate from the data generation.** Today `epoch` means both "new leader" and "wiped data".
3. **An election by quorum**, or a consensus-backed register with compare-and-swap. A single-region directory cannot do it.
4. **Fencing where writes land.** Leases alone also need bounded clock error. Storage must reject the old term.

**This is a platform job.** An engine with replicated storage already has most of it. In a library it means running your own consensus group across objects and paying a cross-region trip on every exclusive op. The library's honest option is an operator-run `forceFailover` that states what may be lost, plus letting each region sell its remaining share.

**To prove, ideally in a small TLA+ model:** at most one leader per term can commit; every acknowledged op is in the next leader's log; every unit is in exactly one of pool, share, transit or sold; a unit held by an unreachable copy is never reissued; mixed versions keep every acknowledged delta.

**Storage loss** is unprotected. A lost leader takes the unsold pool and all exclusive state with it. There is no backup or restore.

## 7. Scale: what breaks first

1. **A million idle objects:** ticking. 20M ticks/s nominal, 200,000 alarms/s, $4.7M a month. This fails first, by a wide margin.
2. **The long tail of routers:** cache hits fall to zero when each isolate sees an object less than 5 times a second. Every op becomes two calls.
3. **A deploy:** every leader is awake, so all of them restart when the deferral ends. Each asks its directory for permission and each copy fetches a full snapshot. Nothing staggers this.
4. **Ten thousand hot objects:** 60,000 or more resident objects at 5 copies each, about $2.4M a month at 100 ops/s. This partitions well, so it is a cost and quota problem more than a design limit.
5. **One very hot object:** default capacity is 8 copies × 5 regions, about 40,000 ops/s by the model. The directory limits it sooner.
6. **Operations:** nobody can list objects, find the stuck ones or migrate them.

## 8. Maturity

Small, readable core with few dependencies and honest documentation. Typecheck passes. The 8 open bugs in BUGS.md all reproduce. The repo has no CI, and the package exports raw TypeScript.

**The simulator is a real asset, and I would extend it.** Rolling upgrades took about 30 lines to simulate, and that found P1. It is not yet full deterministic simulation testing:

- hung calls, duplicates, partitions and clock error live in a separate harness, not in the core simulator;
- the directory has infinite capacity, and there is one router;
- it needs mixed versions, storage faults, deploys as events, and random fault schedules with automatic shrinking;
- a nightly run over many seeds should be required, next to a small set of tests on deployed Cloudflare.

| Keep | Rework | Replace |
|---|---|---|
| Method classes, `Tokens`, `decide` | `leader.ts` (973 lines: split sequencer, bank, membership, handoff) | Directory and polling router |
| Journal, output gate, group commit | Journal format: versioned, chunked | `setTick` keep-alive |
| Handoff protocol and its tests | Simulator (above) | `VirtualCpu` in production |
| Idempotent returns and grants | Policy inputs: real load, spawn cost | Names as identity and placement |

## What a platform team must build

**Library work**
- Object ids, `getOrCreate`, `destroy`, separate admin client
- Protocol and schema versions, unknown-delta preservation, migration hooks
- Sleep and one-object cold mode
- Route updates on change; stale-while-refresh
- Deadlines, `NetError`, retry budgets, op ids for client retries
- Transactional user methods, input validation, codec check before mutation
- Telemetry, `inspect`, per-object kill switch, quotas
- Chunked snapshots, storage cleanup, backup and restore

**Engine work**
- Quorum-replicated leader log, terms, fencing in storage, automatic failover
- Leader moves under a stable name; copies from storage forks or log shipping
- Routing by method class at the gateway
- Verified caller identity; sandbox and CPU limits for tenant code
- Real placement and load signals, capacity management
- Version-aware rollout, metering and billing
- Native read replicas. Cloudflare has an [experimental API in workerd](https://github.com/cloudflare/workerd/pull/6649). I found no public launch, so treat timing as unknown

## Roadmap

**Next 2 weeks: stop losing data and money**
- Make user methods atomic (P7), and refuse to acknowledge deltas from a newer schema (P1)
- Stop the idle tick (P3)
- Add object ids and `getOrCreate` (P2)
- Put a deadline on every call, and do spawns outside the control lock (P6)
- Ship production defaults (P8)
- *Exit:* zero timers when idle; a mixed-version random test passes; CI is on

**2 months: library-ready**
- Full version handshake with rollback; route pushes; telemetry and `inspect`; quotas; kill switch; storage cleanup
- Deploy to three regions and publish the bill against a hand-sharded DO
- *Exit:* one real user, 30 days, at least ten deploys under load, no lost acknowledged op

**6 months: decide on the platform**
- Write the protocol spec, the model and the conformance suite
- Prototype *one* engine feature with a host team. I would pick fenced leader moves under a stable name
- *Stop* if no team prefers this to a sharded counter. Then keep the escrow library and drop the rest

## Five things to fix first

1. **Version every message and journal row, and never acknowledge a delta the leader cannot fully understand.** (P1)
2. **Let cold objects sleep as one Durable Object.** (P3)
3. **Real object ids with a non-destructive `getOrCreate`.** (P2)
4. **Replace the 200 ms directory poll** with routes that change only when told. (P5)
5. **Deadlines on every call, and user methods that take effect fully or not at all.** (P6, P7)

Authentication (P4) joins this list, at the top, for any host without private bindings.

## Not verified

Real Cloudflare latency, eviction, billing and deploy behaviour; a real region outage; the Rivet suite (not rerun). The simulated rollout order is one that per-object version assignment allows, not one I observed in production. Simulator CPU and commit costs are assumptions.

## Rerun

```sh
experiments/limits/node_modules/.bin/tsx --expose-gc reviews/platform-probes/sim-probes.mts [probe]
reviews/platform-probes/worker/run.sh     # ports 8830-8831, about 3 minutes, stops its own server
```
