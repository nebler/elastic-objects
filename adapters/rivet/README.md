# Elastic objects on Rivet Actors

The elastic core (`runtime/src/core`, unmodified) running on [Rivet Actors](https://github.com/rivet-dev/rivet), the open-source alternative to Durable Objects. The adapter is one file, `src/rivet.ts`, about 230 lines. It is the counterpart of `runtime/src/do.ts`.

**Result: the core is host-agnostic in its safety, and not yet in its operations.** No line of the core had to change. No acknowledged sale was lost or repeated, including when we killed or froze the leader's process. But the core still carries several Cloudflare assumptions, listed under [Where the host interface leaks](#where-the-host-interface-leaks).

RivetKit and engine 3.1.5, tested 2026-12-24 on macOS arm64. Local only: nothing here was run on Rivet Cloud or across a real network.

## Run it

```sh
npm install     # includes the Rivet engine binary, about 270 MB in total
npm test        # about 3 minutes; uses ports 8810-8812 on 127.0.0.1
```

The test starts one Rivet engine and **five OS processes, one per region**. Each process serves its own node pool (`region-eu`, `region-asia`, ...), so a copy "in eu" really runs in a different process from the leader. Latency between regions is injected at 10% of the realistic values, as in `runtime/test/workers.test.ts`.

## Test results

| Test | Result |
|---|---|
| Each region is its own process, and every copy and the leader run in the process of their region | pass |
| **TicketSale**: 25 clients, 5 regions, 400 tickets, leader moved us-east → asia during the sale | 400 sold, 0 duplicates, 0 oversold; the audited join count equals the acknowledged joins; copies in all 5 regions |
| **Register**: 20 clients, 3 leader moves with ops in flight | 1,600–2,900 exclusive ops, linearizable; pauses of 28–112 ms; every copy reports the same merge count |
| **SIGKILL** the leader's and a copy's process mid-sale (3 runs) | 0 acknowledged sales lost, 0 duplicates; the leader answers again after 18–21 s |
| **SIGSTOP** the same processes, let replacements take over, then SIGCONT the old ones (3 runs) | 0 lost, 0 duplicates; leader back after 27–31 s |

Things to know when reading this:

- The first two tests also pass on the in-memory core (commit `c5c0d4f`). The crash tests need the durable core (`storage.write`), which was still being finished while these ran.
- The SIGSTOP case is the interesting one. The old leader wakes up with its memory intact and believes it still leads. It cannot acknowledge anything, because the core's output gate waits for a storage commit and Rivet refuses commits from a replaced activation. This is what the result implies; we did not trace the refusal itself in the engine.
- Recovery time is mostly Rivet deciding that a silent process is dead. The tests set that threshold to 7 s, which is what RivetKit uses for local development. With the engine's own default we measured 45 s (one SIGKILL run).
- Buyers whose call failed during the outage do not know whether they got a ticket. In those six runs, 5 to 61 tickets were sold without the buyer hearing about it. That is the missing client-side deduplication described in the runtime README, not a Rivet issue.
- A single action call through the local engine took 2.4–2.6 ms at the median and 89–99 ms at p99, on a busy machine. Do not read it as a Rivet benchmark.

## How it maps

| Core | Durable Objects (`do.ts`) | Rivet (`rivet.ts`) |
|---|---|---|
| node name `TicketSale/3/copy/eu/2` | `idFromName(name)` | key `["TicketSale","3","copy","eu","2"]` |
| region | location hint | node pool (`poolName`); `createInRegion` once there are several datacenters |
| `Net.call` | stub RPC | `c.client().elastic.getOrCreate(key).handle(...)` |
| `setTick` | in-memory timer + 5 s alarm | in-memory timer + `c.keepAwake(promise)` + a 5 s cron job |
| `storage.write` | batched `put` + `sync()` | `c.db.transaction(...)` on SQLite |
| `fatal` | `ctx.abort()` | `c.sleep()` |
| `wake` | alarm handler | cron job `keepAlive` |
| router | Worker | any backend process with a RivetKit client |

## Changes since these results

The results above were measured on the first durable core. Since then the runtime changed (`runtime/CHANGELOG.md`), and the adapter with it:

- `elasticActor` and `elasticClient` need a `secret`. Every message must carry it, so a client that reaches the gateway can no longer send `retire` or `borrow` (leak 10). Keep it on the server.
- The typed API: `elasticClient(def, client, opts).get("show-7", { region }).buy({ userId })`.
- Calls have deadlines (leak 5), failures say whether the op ran (leak 4), staleness is measured on one clock (leak 12), and idle nodes stop ticking, so an actor can sleep.

The suite was run once on the round 2 core: 6 of 6 pass, SIGKILL and SIGSTOP included. It was run again after the move to the typed API (runtime 0.3), with the log cap below: 6 of 6 pass. After review rounds 2 and 3 (with the same cap): 6 of 6 pass. If the engine refuses to start for lack of disk space, cap its log: `RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES=1073741824 npm test`.

## Where the host interface leaks

Ordered by how much they would hurt in production.

| # | Assumption in the core | What happened on Rivet | What a clean interface needs |
|---|---|---|---|
| 1 | **A message can be any size.** Snapshots, handoff images and audits go out as one message. | RivetKit's default limit is 64 KiB. At 2,000 sales (105 KB of state) `moveLeader` failed with `incoming_too_long` and `audit` with `Outgoing message too long`. `tick()` errors are swallowed, so a control loop that cannot spawn copies would fail silently. The adapter raises the limit to Rivet's hard maximum, 16 MiB. DOs hide this until the 32 MiB RPC limit. | `maxMessageBytes`, with chunked snapshots in the core, or a host-side `transferState`. |
| 2 | **Load is a model, not a measurement.** `VirtualCpu` charges 1 ms per op because a DO handles about 1,000 requests/s, and it really delays each op. | A Rivet actor has no such limit. Setting `cpuMs` to 0 removes the fake delay, but then utilization reads 0 and the policy never adds a second copy in a region. Real Cloudflare deployments have the same problem. | `load(): { utilization, queueMs }` from the host. Keep the virtual CPU in the simulator. |
| 3 | **One `setTick` means three things**: call me often, keep me in memory, bring me back after a crash. | They are three separate APIs on Rivet. Timers do not count as activity, so the actor would sleep after 30 s. The shortest cron interval is 5 s. | `setTick(ms)`, `keepResident(on)` and `wakeAt(time)` as separate calls. |
| 4 | **An error is just an error.** The router treats any throw as "may have run". | Rivet distinguishes "no node available", "overloaded" and "stopped before accepting" from a lost reply. The core cannot see this, so it reports buys as ambiguous that certainly did not run. Rivet also hides internal error messages from callers. | `NetError { ran: "no" \| "unknown", retryAfterMs? }`. |
| 5 | **Calls fail quickly.** `Net.call` has no deadline. | A call to an actor on a frozen process can wait until the host declares the process dead. The leader's control loop holds its lock for all of that time. | A deadline on every `call`. |
| 6 | **There is never more than one live activation, or storage rejects the loser.** This is what makes the leader safe, and it is written down nowhere. | Holds on Rivet (SIGSTOP test), and only with `durable: true`. With in-memory state, a frozen leader could come back and sell. | State it as a requirement, and expose the host's activation epoch if it has one. |
| 7 | **"Durable" has a Cloudflare meaning.** On a DO, a reply is held until earlier writes are durable. | Rivet has no output gate. The new journal supplies its own, so this works, but only because `write` resolves after the commit. Row chunks are sized for the DO's 2 MB value limit. | Keep the journal's gate. Define `write` as "atomic, and durable when it resolves". Make the chunk size a host value. |
| 8 | **A region is a fixed string with a DO hint.** `LOCATION_HINTS` and `config.locationHints` live in the core. | A DO hint is best effort. A Rivet pool is strict: with no process in the pool, calls wait and then fail. Neither tells the core where the node really landed. | `place(region)` in the host, a reported actual region, and a `NoCapacity` error that the policy can act on. |
| 9 | **Nodes are free to leave behind.** Old epochs, moved leaders and retired copies remain as tombstones. | Each is an actor with its own SQLite database, on Rivet as on DOs. | `destroy(name)` once every router has moved on. |
| 10 | **Only our code can call a node.** A DO is reachable only through a binding. | Actor actions can be called by any client with access to the gateway. Here that includes `activate`, `borrow` and `retire`. The adapter does **not** protect them. | An authenticated caller role on each message, or a host rule that internal methods accept nodes only. |
| 11 | **The caller's region is known.** | Workers get it from the request. A Rivet backend has to work it out. | Leave it to the router, and document it. |
| 12 | **Clocks agree.** `stalenessMs` compares the leader's clock with the copy's. | True on one machine, on either host. Not true across machines. | A host clock error bound, or staleness measured by round trip. |

What did **not** leak: names and IDs (both hosts address by name; Rivet allows 1,024 bytes per key), message encoding (Map, Set, BigInt, Date, bytes, `undefined` and NaN survive an action call; `-0` becomes `0`), and single-threadedness. The last one works because the core makes each decision in one synchronous step. Both hosts interleave at every `await`. A host with real threads would need a lock per node, and the interface should say so.

### Proposed host interface

```ts
interface Host {
  self: { name: string; region: Region; activation?: number };   // where it really runs (8, 6)
  call(to: string, method: string, args: unknown, opts: { deadlineMs: number }): Promise<unknown>; // throws NetError (4, 5)
  place(name: string, region: Region): Promise<{ region: Region }>;  // may land elsewhere, or throw NoCapacity (8)
  destroy(name: string): Promise<void>;                              // (9)

  storage: {
    get(key: string): Promise<unknown>;
    /** All or nothing. Durable when it resolves. Rejects if this activation was replaced. */
    write(rows: Record<string, unknown>): Promise<void>;             // (6, 7)
  };

  setTick(ms: number | null): void;       // best effort, in memory
  keepResident(on: boolean): void;        // costs money on some hosts (3)
  wakeAt(at: number | null): Promise<void>; // survives a crash (3)
  restart(reason: Error): void;           // drop memory, rebuild from storage

  load(): { utilization: number; queueMs: number };                 // (2)
  limits: { messageBytes: number; valueBytes: number };             // (1, 7)
  clock: Clock;
  rand: Rand;

  /** Optional. The core falls back to call() and chunked snapshots. */
  fork?(from: string, to: string, region: Region): Promise<void>;
  move?(name: string, region: Region): Promise<void>;
}
```

`fork` and `move` are where a host can beat the library. `Net.call`'s first argument (`from`, a region) exists only to inject latency, so it moves into the simulator.

## What the engine could do that a library cannot

Not built. This is what Rivet's own building blocks suggest.

- **Move the leader without changing its name.** Rivet already restarts an actor on another node under the same key and fences the old one. Within one control plane, a leader handoff could be "reschedule to that pool". The core's prepare / activate / seal / forward protocol, the forwarding tombstones and most stale-route handling would disappear.
- **Start copies from a fork.** [Actor forks](https://rivet.dev/docs/actors/fork/) are copy-on-write; Rivet [says](https://rivet.dev/changelog/2026-11-11-introducing-actor-forking-for-sqlite/) one takes 20 ms at any database size. That would remove leak 1 for spawning. A fork copies the parent's escrow share too, so `onFork` must drop it first, or the same tickets would exist twice.
- **Route by method in the gateway.** The gateway could send reads and merges to the nearest copy, with no directory lookup and no cached topology.
- **Feed copies from the storage log**, instead of gossip through the leader's JavaScript.
- **Detect failure in one place.** The engine already knows which process is gone.

The blocker is regions. Rivet 3 runs a control plane in [one region today](https://rivet.dev/docs/deploy/self-host/control-plane/multi-region/), and multi-region support is announced but not released. On Rivet 3 an elastic object can currently spread load across machines, not across continents.

## Files

- `src/rivet.ts`: the adapter: `elasticActor(defs, opts)`, `elasticClient(def, client, opts)`, `RivetNet`
- `test/cluster.ts`, `test/region.ts`: local engine and one process per region
- `test/rivet.test.ts`: sale, linearizability, convergence, placement
- `test/crash.test.ts`: SIGKILL and SIGSTOP
