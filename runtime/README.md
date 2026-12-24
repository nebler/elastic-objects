# @elastic-objects/runtime

An **elastic object** is one logical stateful object, hosted on Cloudflare Workers and Durable Objects, that copies itself toward its users when it gets hot. You sort each method into one of four classes, and the runtime decides where each call runs:

| class | runs on | consistency | example |
|---|---|---|---|
| `read` | nearest copy | bounded staleness (`stalenessMs` is reported) | `stock` |
| `merge` | nearest copy, gossiped to the rest | converges (state is a lattice) | `join` the queue |
| `exclusive` | the one leader | linearizable with respect to other exclusive ops; may see merges and escrow ops late (see [below](#what-an-exclusive-op-sees)) | `addTickets` |
| `escrow` | nearest copy, against its share of tokens | never oversells | `buy` |

This is a research prototype (about 3,400 lines of TypeScript, including the simulator). State is durable: an acknowledged op survives the restart of any object ([details](#durability)). It runs locally with injected inter-region latency. Nothing here has been deployed.

```ts
import { defineElastic, lattice } from "@elastic-objects/runtime";

export const TicketSale = defineElastic<Sale, { tickets: number }>({
  name: "TicketSale",
  state: () => ({ total: 0, soldBy: {}, sales: {}, joined: {} }),   // bottom of the lattice
  init: ({ tickets }) => ({ ...empty(), total: tickets }),            // first delta at reset
  join(a, b) {                                                        // commutative, associative, idempotent
    a.total = Math.max(a.total, b.total);
    lattice.maxMap(a.soldBy, b.soldBy);
    lattice.union(a.sales, b.sales);
    lattice.maxMap(a.joined, b.joined);
    return a;
  },
  read: { stock: (s, _, ctx) => ({ remaining: s.total - lattice.sum(s.soldBy), stalenessMs: ctx.stalenessMs }) },
  merge: { join: (s, _, ctx) => ({ ...empty(), joined: { [ctx.replica]: (s.joined[ctx.replica] ?? 0) + 1 } }) },
  escrow: {
    total: ({ tickets }) => tickets,
    ops: {
      buy: {
        take: 1,
        apply: (s, { userId }, [ticket], ctx) => ({ result: { ticketId: ticket }, delta: /* record the sale */ }),
        exhausted: () => ({ soldOut: true }),
      },
    },
  },
  exclusive: {
    addTickets: (s, { n }, ctx) => { ctx.mint(n); return { result: { total: s.total + n }, delta: { ...empty(), total: s.total + n } }; },
  },
});
```

The full object is in `examples/ticket-sale.ts`. To host it:

```ts
// worker.ts
import { elasticObject, elasticClient } from "@elastic-objects/runtime";
export const TicketSaleDO = elasticObject(TicketSale, "ELASTIC", (env) => ({ latency: { scale: 1 } }));
let client;
export default {
  async fetch(req, env) {
    client ??= elasticClient(TicketSale, env.ELASTIC);           // one per isolate (topology cache)
    const out = await client.call("eu", "buy", { userId: "u1" }); // { ok, value, stalenessMs?, served }
    return Response.json(out);
  },
};
```

```jsonc
// wrangler.jsonc
"durable_objects": { "bindings": [{ "name": "ELASTIC", "class_name": "TicketSaleDO" }] },
"migrations": [{ "tag": "v1", "new_sqlite_classes": ["TicketSaleDO"] }]
```

The client also has `reset(params)`, `stats()`, `audit()`, `moveLeader(region)` and `sequence(region, steps)`.

`audit()` returns the state and where every token is, as one consistent snapshot: `pool + Σ shares + sold == minted` holds exactly, also under load. `shares` counts tokens in flight to or from a copy (`inTransit` says how many). Ops at the leader pause while it is taken, for one round trip to the farthest copy. If a copy does not answer, `consistent` is `false`, `missing` names it, and the sum is only a lower bound.

## Rules for the object author

- State is a **join-semilattice**: every field only grows, and `join` is a pointwise max or union. `join(into, from)` may mutate `into`. It must not keep references to mutable parts of `from`.
- A merge returns a **delta**, never an increment. For a counter, send this replica's new cumulative count, `{[ctx.replica]: n + 1}`. A replayed delta then cannot double count.
- An exclusive op returns `{ result, delta }`. It needs the leader's total order to make its *decision*. Its state change is still a lattice delta, which then gossips like any other.
- State may hold what JSON can, plus `Map`, `Set`, `Date`, `bigint`, `Uint8Array`, `undefined` and non-finite numbers. Anything else (functions, class instances, other typed arrays) does not survive a restart; functions, symbols and other typed arrays fail the write.
- The runtime cannot check commutativity (neither can the Blood compiler; see `blood/`). The property tests in `test/` are the check.

### What an exclusive op sees

Exclusive ops are linearizable **among themselves**: they run one at a time, in one order that respects real time, across leader moves and crashes. They are not linearizable with merges and escrow ops. Those reach the leader by gossip, so an exclusive op that reads `sold` can be a gossip interval plus a one-way trip behind (longer if a copy is down). `addTickets` does not care. "Close the sale once 900 are sold" does.

For ops that care, list them in `fresh`:

```ts
defineElastic({ ..., exclusive: { closeIfSold: ... }, fresh: ["closeIfSold"] });
```

Before a `fresh` op runs, the leader pulls every copy's unsent deltas. The op then sees every merge and escrow op that was acknowledged before the call began. The cost is one round trip from the leader to the farthest copy (up to 200 ms or so with the default regions) and one message per copy, per op. If a copy cannot be reached, the op fails without running. It is still not a global freeze: copies keep selling while it runs, so ops concurrent with it may be missed.

## Design

```
            ┌──────── Worker (router, ElasticClient) ────────┐
 client ──▶ │ exclusive → leader; else → copy in caller's    │   topology cached 200 ms
            │ region, or nearest region with one             │
            └───────┬───────────────┬───────────────┬────────┘
                    ▼               ▼               ▼
              copy (eu/0)     copy (asia/1)     leader (us-east)  ◀── directory (home region):
              share: 37       share: 12         pool: 812             epoch + topology
                 │  ▲            │  ▲             ▲   │
                 └──┴─ gossip ───┴──┴─────────────┘   └─ control loop every 250 ms:
                  (deltas up, others' deltas down,       spawn / retire / move leader
                   load reports, unused tokens back)
```

Each node is a Durable Object of the same class. Its role and region are encoded in its name, for example `TicketSale/3/copy/eu/2` (object/epoch/role/region/index). The core (`src/core/*`) never touches Cloudflare APIs. It talks to the outside through `Net` (messages), `NodeStorage` (a durable key-value store with atomic batches), `Clock` and `Rand`, which is why the same code runs in DOs (`src/do.ts`) and in the deterministic simulator (`src/core/sim.ts`).

| piece | file | what it does | where the idea comes from |
|---|---|---|---|
| method classes | `core/define.ts` | `defineElastic`, lattice helpers | CALM / Hydro (`research/prior-art.md` §3); `SYNTHESIS.md` "Lattice Objects" |
| copies | `core/copy.ts` | local reads, local merges, delta buffer, escrow share | Anna's per-key replication; Rust prototype replicas (`experiments/elastic-prototype`) |
| delta gossip | `copy.gossip`, `leader.gossip` | star topology; the leader keeps a versioned delta log and answers each copy with only what it has not seen, or a snapshot if it is too far behind | delta-state CRDTs (Almeida et al., `research/implementation.md` §3) |
| adaptive gossip | `copy.tick` | every 50 ms while busy; with nothing to send, one heartbeat per second | `research/implementation.md` §3: empty RPCs dominate the bill |
| bounded staleness | `copy.op` (read) | a read older than `maxStalenessMs` triggers a sync first, which waits at most a quarter of the bound; `stalenessMs` is always reported | Rust prototype, "no backpressure ⇒ unbounded staleness" |
| backpressure | `core/cpu.ts`, `copy.op` | each object has a virtual CPU and rejects with `overloaded` past `maxQueueMs` of queued work; copies refuse merges past `maxPendingDeltas` unsent deltas; the router retries one other copy | DO's ~1k req/s soft limit; simulation's 1 s shedding rule |
| leader + total order | `core/leader.ts` | exclusive ops run synchronously, numbered by `seq` | Rust prototype leader; Calvin-style sequencing |
| escrow | `core/escrow.ts`, `leader.borrow`, `copy.escrowOp` | tokens are integer ranges; copies spend their share locally, borrow ahead of time at low water, return excess when idle; the leader grants at most half of what is left and reclaims half from holders when empty; borrows carry ids so a retry is idempotent | demarcation protocol / escrow transactions (`research/implementation.md` §4); `SYNTHESIS.md` next step 3 |
| durability | `core/journal.ts`, `core/durable.ts` | every node keeps a redo journal in its own storage; an output gate holds each reply and message until the changes behind it are on disk; group commit | write-ahead logging; DO output gates; `research/implementation.md` §2–4 |
| recovery | `recover()` in each node | reload, then: a leader checks its epoch with the directory before serving, a copy syncs with the leader before serving, the directory resends owed messages | `research/implementation.md` §2 |
| leader handoff | `leader.handoff` | DOs cannot move, so: pre-copy the image to a new DO in the target region, close the gate, drain in-flight ops, record the intent, ship the tail, then seal the old leader, which only forwards from then on; a restart in between resumes the handoff; the directory accepts only newer (epoch, version) topologies | pre-copy migration (prototype experiment 3); fenced handoff (`research/implementation.md` §2) |
| policy | `core/policy.ts` | pure function: spawn where *origin* demand ≥ 10 ops/s; scale by utilization; retire quiet regions after 5 s; move the leader to the RTT-weighted centroid of *exclusive* demand (25% gain, 5 s cooldown) | simulation policy fixes: demand credited to origin; leader follows exclusive ops only |
| continuation shipping | `client.sequence` | a list of steps with ≥ 2 leader-bound steps is shipped to the leader in one round trip; otherwise it runs step by step | simulation: shipping pays off only with ≥ 2 dependent remote steps |
| events + stats | `core/events.ts` | event log (spawn, retire, leader_move, borrow, reclaim, reset); EWMA rates; a 5 s latency window in the router | dashboard contract (`demo/CONTRACT.md`) |
| regions + latency | `core/regions.ts` | 5 regions, RTT matrix (us-east↔eu 80 ms, ↔asia 150 ms, ↔sa 120 ms, same-region 2 ms), `scale` factor; `LOCATION_HINTS` for production | simulation RTT table |
| timers | `core/clock.ts` (`coalescingClock`), `do.ts` | one armed platform timer per DO, shared by the virtual CPU and injected latency; the *callee* sleeps both latency legs; ticks are in-memory timers with a 5 s keep-alive alarm, which also wakes a restarted node | measured locally: with a few hundred pending timers, workerd fired a 5 ms sleep 800 ms late, and a 50 ms alarm means a storage write per tick |
| deterministic sim | `core/sim.ts` | virtual clock + seeded jitter; lost messages, crashes and restarts; messages are structured-cloned like RPC; the same seed gives the same run | FoundationDB-style simulation testing |

### Durability

**The guarantee.** Once a call has returned `ok`, its effect survives the loss of memory of any node, or of all of them at once, at any time. In detail:

- An acknowledged merge, escrow or exclusive op is in the final state exactly once. No token is lost or sold twice.
- There is never more than one serving leader per epoch, whatever crashes during a handoff.
- An op that returned an error may or may not have happened (`overloaded` and `retired` mean it did not). It is not re-run for you.
- Nobody sees a change that a crash can undo, not even in a read.

It assumes that a Durable Object's storage survives and that the platform runs one instance per id, both of which Cloudflare promises. Losing a DO's *storage* is not covered. While a node is down its work waits: exclusive ops and borrows wait for the leader, and a share waits with its copy. There is no failover, because the platform restarts the same object.

**How.** A node changes memory first and logs the change to its journal. The *output gate* (`Journal.release`) then holds every reply and every outgoing message until all changes made before it are on disk. This covers all messages in one place, so no code path can acknowledge first and persist later. Each commit is atomic, so a sale and the spent ticket are stored together or not at all.

| node | keeps on disk | on restart |
|---|---|---|
| leader | state, log of deltas, escrow bank (pool, minted, latest grant per copy, applied returns), exclusive `seq`, copy list, handoff progress | gate stays closed until the directory confirms the epoch, or until an interrupted handoff is finished |
| copy | only what nobody else has: its unacknowledged deltas, its share, tokens being returned | fetches a snapshot from the leader before serving (until then it forwards), resends deltas and returns, fetches a grant it may have lost |
| directory | topology, epoch, messages a reset still owes | resends `retire` / `init` until acknowledged |

Not durable, on purpose: demand rates, utilization, and the newest entries of the event log.

**What it costs.** Measured numbers are in [Cost of durability](#cost-of-durability). In short:

- *Rows.* One commit writes one row (more only above 500,000 characters). A write op costs about one row on the copy that serves it, plus a share of the leader's row for the gossip that carries it. Ops that arrive while a commit is in flight share the next one, so rows per op fall as load rises. Reads, idle ticks and heartbeats write nothing. The journal keeps up to 512 log rows and reuses their slots, so it never pays for deletes. A checkpoint replaces the log when the log has outgrown it.
- *Latency.* A write op waits for one commit, sometimes for the rest of the previous one too. A read waits only if its node has a commit pending.
- *Alarms.* Each active node also re-arms its keep-alive alarm every 5 s, which is billed as a row: 17,280 rows per node per day.
- `config.commitMs` (default 0) adds a group-commit window: fewer rows, more latency. `config.durable: false` keeps everything in memory, as before.

**For hosts.** `Deps.storage` needs `write(rows)`, an atomic and durable batch, next to `get` and `put`. Without it nodes run in memory. After a restart, build the node again and call `wake()` (or just deliver the next message). `Deps.fatal(e)` is called when a write fails: drop the node and rebuild it.

#### Cost of durability

*Simulator.* 5 regions, 49% `stock`, 20% `join`, 30% `buy`, 1% `addTickets`, open loop, 8 seeds of 5 s each, virtual time. "Before" is the in-memory runtime. The commit time is an assumption, so the added latency is too. Latencies are p50 / p99 in ms.

| offered/s | variant | ok/s | `stock` | `join` | `buy` | `addTickets` | rows per write op |
|---|---|---|---|---|---|---|---|
| 200 | before | 200 | 3.5 / 6 | 3.5 / 6 | 3.5 / 46 | 98 / 287 | 0 |
| 200 | 2 ms commit | 199 | 3.5 / 6 | 5.5 / 8 | 5.5 / 119 | 151 / 602 | 1.37 |
| 200 | 10 ms commit | 198 | 3.5 / 7 | 13.5 / 17 | 13.5 / 48 | 145 / 680 | 1.36 |
| 1000 | before | 993 | 3.5 / 4 | 3.5 / 4 | 3.5 / 6 | 102 / 520 | 0 |
| 1000 | 2 ms commit | 993 | 3.5 / 4 | 5.5 / 6 | 5.5 / 7 | 109 / 490 | 1.09 |
| 1000 | 10 ms commit | 1004 | 8.8 / 20 | 16.6 / 23 | 16.6 / 39 | 119 / 638 | 0.87 |
| 3000 | before | 2999 | 3.5 / 4 | 3.5 / 4 | 3.5 / 76 | 101 / 212 | 0 |
| 3000 | 2 ms commit | 3002 | 3.6 / 6 | 5.6 / 7 | 5.6 / 89 | 102 / 220 | 1.03 |
| 3000 | 10 ms commit | 2995 | 13.7 / 22 | 18.1 / 24 | 18.3 / 125 | 116 / 231 | 0.52 |

A write op pays one commit. With slow commits and high load, reads pay too, because their node almost always has a commit pending. The p99 of `buy` and all `addTickets` numbers depend mostly on where the leader happens to be, and vary between runs. `commitMs: 5` with a 2 ms commit adds 5 ms to writes and saves little below 1000/s (1.33 rows instead of 1.37 at 200/s), but almost half the rows at 3000/s (0.56 instead of 1.03).

At $1 per million rows, a million write ops cost roughly $0.50 to $1.40 in rows.

*Local workerd.* Real Durable Objects and SQLite on one laptop, no injected latency or virtual CPU, closed loop, 4 s per run, median of 3. Other jobs were running on the machine and single runs varied by up to 2.6×, so read these as rough.

| op | clients | ops/s before → after | p50 ms | p99 ms |
|---|---|---|---|---|
| `buy` | 5 | 993 → 753 | 3 → 4 | 39 → 42 |
| `buy` | 50 | 8793 → 1446 | 3 → 18 | 37 → 221 |
| `addTickets` | 5 | 3441 → 788 | 0 → 3 | 6 → 36 |
| `addTickets` | 50 | 6023 → 1433 | 3 → 21 | 142 → 185 |

So saturated local throughput drops by a factor of 4 to 6. All objects share one thread and one disk here, so this says little about the limit of a deployed object.

### Why escrow makes "buy" local

A plain `buy` would be exclusive: every buyer in Asia pays 150 ms to us-east, and one leader caps throughput at about 1 / (exclusive cost). With escrow the leader hands each copy a range of ticket numbers. A copy sells from its range without asking anyone. It talks to the leader only when it runs low, and then it borrows a batch sized to its recent demand. Two properties carry the whole safety argument:

1. The ranges are disjoint, so no number is sold twice.
2. A number leaves the pool once (granted, or returned and granted again), so sales can never exceed what was minted.

`audit()` checks both, and it checks conservation as well: `pool + Σ shares + sold == minted`. Near sell-out a copy can answer `sold_out` while another region still holds a few tickets. The leader reclaims before it says "exhausted", but the answer can still be early by a few tickets, or by a whole share if the copy holding it is down. It is never late. A copy that cannot reach the leader does not guess: it refuses with `overloaded`.

## Tests

`npm test` runs two Vitest projects. All 56 tests pass (52 sim, 4 workers), in about 40 s on a busy laptop. `SEEDS=n` sets the number of seeds of the randomized harnesses.

- **sim** (Node, deterministic, virtual time; `test/sim.test.ts`, `test/policy.test.ts`):
  - a ticket sale sells exactly the stock, from every region, with no duplicates, and conserves tokens;
  - **no oversell under concurrent buys** across 5 regions, on 10 seeds with varying chunk sizes;
  - `addTickets` mints non-colliding numbers;
  - **concurrent resets mint once**;
  - **merges converge** on every copy after quiescence;
  - **exclusive ops are linearizable among themselves across 5 leader migrations with ops in flight**. The check replays in `seq` order and also checks real-time order;
  - the leader follows exclusive ops and not reads;
  - a **seeded randomized harness** (random mix, regions, latency scale, gossip interval, chunk size and forced moves) holds every invariant on 20 seeds. It also passed on 150 seeds with `SEEDS=150`, and the same seed replays the same run;
  - the policy has unit tests;
  - adversarial tests from review (`test/review.sim.test.ts`, see `REVIEW.md`): a handoff while copies are idle and behind, a reset during a handoff, repeated leader moves during a sell-out, copies retiring mid-borrow, lost gossip / borrow / release / activate messages (the simulator can drop a request or a reply), and a randomized harness with 3% of data-path messages lost;
  - crash tests (`test/crash.sim.test.ts`): leader, copy and directory crashes during a sale; the old or the new leader crashing at every 15 ms of a handoff; a crash at the instant of a reply; a failed storage write; lost control messages; `audit()` under load; `fresh` ops; the journal itself; and a randomized harness with a crash every ~300 ms plus 3% of *all* messages lost, which checks that no acknowledged op is missing and that every token is accounted for.
- **workers** (`@cloudflare/vitest-plugin`: real workerd, real DOs, RPC and alarms; `test/workers.test.ts`):
  - copies spawn, merges converge and nothing is oversold under 25 concurrent clients;
  - exclusive ops stay linearizable among themselves through 3 leader migrations;
  - objects are aborted mid-flight every 250 ms during a sale, then all at once, and no acknowledged op is missing;
  - after a restart, a copy's alarm alone brings it back to deliver its unsent ops.

The randomized harness found one real bug during development. A client-forced handoff raced the leader's own control loop: two handoffs ran at once, and a copy registered on a sealed leader lost acknowledged sales. Control actions now run under one lock.

### Crashing nodes in the simulator

```ts
const w = new SimWorld(TicketSale, { seed: 7, storageMs: 2 }); // storageMs: virtual ms per commit (an assumption)
await w.run(async () => {
  await w.client.reset({ tickets: 100 });
  const leader = (await w.client.topology(true))!.leader.name;
  w.crash(leader);          // memory gone, storage kept; stays down, calls to it throw
  await w.clock.sleep(500);
  w.restart(leader);        // rebuilt from storage; resumes timers and retries
  w.crash(leader, 300);     // or: down for 300 ms, then restarts by itself (0 = an eviction)
});
```

- Any node can crash: the directory (`TicketSale/dir/us-east`), a leader or a copy. `w.nodes` holds the running ones, `w.isDown(name)` tells the rest.
- At a crash, calls the node was handling fail, its own calls and timers never continue, and a storage write in flight has either landed whole or not at all (seeded).
- Messages it had already sent still arrive. `fault` drops messages as before.
- `w.storage` counts `commits`, `rows` and `chars` written; `w.crashes` counts crashes.
- `config: { durable: false }` turns persistence off.

## Known gaps

- **Failures not covered.** Loss of a DO's storage, and long partitions: a copy that is cut off sells its share and then refuses, and its tokens stay with it until it is back. A leader that restarts while the directory is unreachable stays closed until it answers.
- **Commit latency in production is unknown.** The simulator assumes 2 ms per commit. Nothing has been measured on deployed Durable Objects.
- **Snapshots are whole.** A checkpoint, a handoff and a restarted copy each serialize the full state. Checkpoints are rare enough that the bytes stay proportional to the log, but each one blocks its node while it is encoded.
- **Staleness.** The bound is best effort, measured on one clock, which is exact locally. Across machines it needs the frontier-based scheme in research §3.
- **Idempotence.** Merges are idempotent by construction (cumulative components). Borrows and token returns carry ids and are applied once. The router retries an op only when it knows the op did not run (`retired`, `overloaded`) or the op is a read; after an ambiguous failure (the RPC threw) a buy, join or exclusive op is reported as an error, not re-run. Client-level retries are still not deduplicated.
- **Control-plane messages** are idempotent and retried: `retire` and `init` of a reset from the directory's durable outbox, `setTopology` by the leader's tick, `activate` until answered. A copy whose `retire` was lost learns it from its next gossip. If `prepare` is lost the handoff is abandoned, and the policy or the caller tries again. `reset` throws after 10 s without an answer from the new leader and goes on trying in the background.
- **Gossip** is a star through the leader. That is fine for a handful of copies and becomes a bottleneck with many.
- **The virtual CPU** models capacity. It does not measure real CPU. Locally every DO shares one workerd thread.
