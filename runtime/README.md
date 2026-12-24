# @elastic-objects/runtime

An **elastic object** is one logical stateful object, hosted on Cloudflare Workers and Durable Objects, that copies itself toward its users when it gets hot. You sort each method into one of four classes, and the runtime decides where each call runs:

| class | runs on | consistency | example |
|---|---|---|---|
| `read` | nearest copy | may be old; says how old at most (`stalenessMs`) | `stock` |
| `merge` | nearest copy, gossiped to the rest | converges (state is a lattice) | `join` the queue |
| `exclusive` | the one leader | linearizable with respect to other exclusive ops; may see merges and escrow ops late (see [below](#what-an-exclusive-op-sees)) | `addTickets` |
| `escrow` | nearest copy, against its share of tokens | never oversells | `buy` |

This is a research prototype (about 5,000 lines of TypeScript, including the simulator). State is durable: an acknowledged op survives the restart of any object ([details](#durability)). It runs locally with injected inter-region latency. Nothing here has been deployed. What changed recently: [CHANGELOG.md](CHANGELOG.md).

```ts
import { defineElastic, lattice } from "@elastic-objects/runtime";

export const TicketSale = defineElastic<Sale, { tickets: number }>({
  name: "TicketSale",
  state: () => ({ total: 0, soldBy: {}, sales: {}, joined: {} }),   // bottom of the lattice
  init: ({ tickets }) => ({ ...empty(), total: tickets }),            // first delta at creation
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
    const sale = client.get("show-7");                           // one object among many; nothing is sent
    const opts = { key: req.headers.get("idempotency-key") ?? undefined };
    let out = await sale.call("eu", "buy", { userId: "u1" }, opts);
    if (!out.ok && out.code === "not_found") {
      await sale.create({ tickets: 100 });                       // idempotent: two racing creators make one object
      out = await sale.call("eu", "buy", { userId: "u1" }, opts);
    }
    return Response.json(out);                                   // { ok, value, served } or { ok: false, code, ran, retryable }
  },
};
```

```jsonc
// wrangler.jsonc
"durable_objects": { "bindings": [{ "name": "ELASTIC", "class_name": "TicketSaleDO" }] },
"migrations": [{ "tag": "v1", "new_sqlite_classes": ["TicketSaleDO"] }]
```

### Objects and their life

| call | what it does |
|---|---|
| `client.get(id)` | the router of one object. Any number of objects share a definition; an id is any string up to 256 characters. The client itself is the definition's one unnamed object |
| `create(params)` | makes the object unless it exists, and returns `{ created }`. Repeat it, race it, retry it: nothing is erased |
| `destroy()` | removes the object that exists now; a `destroy` that arrives late does not hit one created since. Its nodes and its directory keep only a tombstone, which fences late messages. A router with an old topology can still reach a copy that has not heard of it: such calls are answered, and lost, for about a gossip round, or until a cut-off copy is back in contact |
| `reset(params)` | `destroy` and `create` in one step. It **erases** a live object; do not use it to make sure one exists |

Bad parameters (a negative count, `init` throwing) are refused before anything is created or erased. `config.home` is part of an object's address: changing it makes existing objects unreachable.

For operators and tests there are also `stats()`, `audit()`, `moveLeader(region)` and `sequence(region, steps)`. These and the lifecycle calls throw an `ElasticError`; `call` never throws.

### When a call fails

Every failure is `{ ok: false, code, ran, retryable, detail }`.

- `ran: "no"`: nothing happened. `retryable` is true if the same call may work later.
- `ran: "unknown"`: the answer was lost or late, and the op may have run. Here `retryable` is true only if repeating the call cannot do harm: a read, or a call with a key.

| code | ran | meaning |
|---|---|---|
| `overloaded`, `retired` | no | too much queued work; the route was stale twice |
| `unreachable` | either | a node that had to answer did not |
| `timeout` | unknown | the deadline passed (`timeoutMs`, default 10 s) |
| `not_found` | no | never created, or destroyed |
| `bad_argument` | no | not a whole number of units, an unknown region, a value state cannot hold, a key used for another op |
| `threw` | no | your method threw. Its changes were discarded |
| `unknown_op`, `version` | no | the node runs older code than the caller, or than its peer |
| `unauthorized` | no | the secret is missing or wrong |
| `storage` | no | the node could not read its disk |

Every message between nodes has a deadline too (`rpcTimeoutMs`, 3 s), so a region that hangs holds up neither purchases, spawns nor leader moves elsewhere. An op that waits 3 s for a leader that is moving or restarting is refused with `ran: "no"`.

### Retrying safely

```ts
const key = crypto.randomUUID();
let out = await sale.call("eu", "buy", args, { key, first: true });   // nearest copy, as fast as without a key
if (!out.ok && out.retryable) out = await sale.call("eu", "buy", args, { key });  // runs at most once, same answer
```

Calls with the same key run at most once, for merge, exclusive and escrow ops, across copies, leader moves and restarts. A repeated call gets the original answer, marked `replayed: true`. An op that failed with `ran: "no"` does not use up its key. Repeat the call with the same arguments: a key that comes back with another op or other arguments is refused as `bad_argument`, because the recorded answer is not about that call. So leave out what changes between attempts, such as a timestamp.

- **Without `first`** the leader runs the op, after asking every copy whether it has seen the key. That costs a round trip to the leader and one to the farthest copy, and a row on every copy. (Exclusive ops go to the leader anyway, so for them a key is free.) If a copy does not answer, the result is `ran: "unknown"` and the op does not run. This is the default, because it is right even if you do not know whether the key was used.
- **With `first: true`** you promise that the key was never sent before. The nearest copy runs the op at once and remembers the key.
- **Retention.** An object remembers its last 20,000 keys for 10 minutes (`config.keys`), whichever limit is reached first. After that a retry runs again. Above 33 keyed writes a second the count comes first: at 1,000 a second a key lasts 20 seconds. `stats().leader.keys.evicted` counts keys dropped early. Keys belong to one life of an object: after `destroy` and `create` an old key runs again. Keys are kept with the state, so they add to checkpoints and leader moves.
- The router never repeats a write by itself after an ambiguous failure, key or not. That is the caller's decision.

### Audit

`audit()` returns the state and where every token is, as one consistent snapshot. The runtime counts spent tokens itself, and checks that `pool + Σ shares + spent == minted` and that no token is in two places. `shares` counts tokens in flight to or from a copy (`inTransit` says how many). Ops at the leader pause while it is taken, for one round trip to the farthest copy. `consistent` is `false` if anything is wrong: `missing` names copies that did not answer, and `problems` says the rest in words.

## Rules for the object author

- State is a **join-semilattice**: every field only grows, and `join` is a pointwise max or union. `join(into, from)` may mutate `into`. It must not keep references to mutable parts of `from`.
- A merge returns a **delta**, never an increment. For a counter, send this replica's new cumulative count, `{[ctx.replica]: n + 1}`. A replayed delta then cannot double count.
- **Methods are atomic.** If one throws, returns a promise or returns something that cannot be stored, nothing changed: no state, no tokens, no mint, no `seq`. The runtime tries the join on an empty state first, so a delta that breaks `join` is refused as well.
- **State is read-only inside a method.** `s.n++` throws. Only the delta you return is stored and gossiped. The view also hides inherited names, so `s.tokens["constructor"]` is `undefined` unless you stored it. `structuredClone(s)` does not work on it; use `detach(s)`.
- Map keys are often user input. In `join`, use the `lattice` helpers (`maxMap`, `union`, `get`, `put`, `child`) instead of `k in m` or `m[k] ??= {}`: they can hold any key, `__proto__` included.
- Numbers of units (`take`, `mint`, `escrow.total`) must be whole. `take` is 1 to 1,000,000, `mint(0)` is allowed, and everything else is refused as `bad_argument`.
- An exclusive op returns `{ result, delta }`. It needs the leader's total order to make its *decision*. Its state change is still a lattice delta, which then gossips like any other.
- State may hold what JSON can, plus `Map`, `Set`, `Date`, `bigint`, `Uint8Array`, `undefined` and non-finite numbers. Anything else (functions, class instances, other typed arrays) is refused.
- The runtime cannot check commutativity (neither can the Blood compiler; see `blood/`). The property tests in `test/` are the check.

### Changing the state's shape

During a rolling deploy, copies and leader run different versions. Every message and checkpoint carries the sender's schema: `version` and the names of the top-level fields.

- **Adding a top-level field** needs nothing, as long as `state()` lists it. Old state gets the empty value. If a copy is upgraded before the leader, it keeps writes to the new field on its own disk and delivers them once the leader is upgraded. Until then other copies do not see them, and `audit()` is not `consistent`.
- **Changing what a field means, a nested shape, or a method's class, and renaming or removing a field,** needs a higher `version`, and `migrate(old, fromVersion)` if old state must be converted. `migrate` also gets deltas, and empty fields are left out, so **every field of `old` may be missing**. It must turn old deltas into deltas: migrating two and joining them has to give the same as joining first. Until the leader is upgraded, upgraded copies keep all their writes back. Copies that are older than their leader forward every op to it, and hand back their tokens.
- **Rolling back** past a field that already has data: the old code refuses to start on the newer state (`version`, `ran: "no"`) instead of losing it. Deploy the newer code again.

The runtime cannot see a changed nested shape or meaning. If you do not raise `version` for it, old nodes will join it their way.

### What an exclusive op sees

Exclusive ops are linearizable **among themselves**: they run one at a time, in one order that respects real time, across leader moves and crashes. They are not linearizable with merges and escrow ops. Those reach the leader by gossip, so an exclusive op that reads `sold` can be a gossip interval plus a one-way trip behind (longer if a copy is down). `addTickets` does not care. "Close the sale once 900 are sold" does.

For ops that care, list them in `fresh`:

```ts
defineElastic({ ..., exclusive: { closeIfSold: ... }, fresh: ["closeIfSold"] });
```

Before a `fresh` op runs, the leader pulls every copy's unsent deltas. The op then sees every merge and escrow op that was acknowledged before the call began. The cost is one round trip from the leader to the farthest copy (up to 200 ms or so with the default regions) and one message per copy, per op. If a copy cannot be reached, the op fails without running (`ran: "no"`). It is still not a global freeze: copies keep selling while it runs, so ops concurrent with it may be missed.

## Design

```
            ┌──────── Worker (router, ElasticClient) ────────┐
 client ──▶ │ exclusive → leader; else → copy in caller's    │   topology: asked once, then
            │ region, or nearest region with one             │   updated by op replies
            └───────┬───────────────┬───────────────┬────────┘
                    ▼               ▼               ▼
              copy (eu/0)     copy (asia/1)     leader (us-east)  ◀── directory (home region):
              share: 37       share: 12         pool: 812             epoch + topology
                 │  ▲            │  ▲             ▲   │
                 └──┴─ gossip ───┴──┴─────────────┘   └─ control loop every 250 ms:
                  (deltas up, others' deltas down,       spawn / retire / move leader
                   load reports, unused tokens back)
```

Each node is a Durable Object of the same class. Its role and region are encoded in its name, for example `TicketSale:show-7/3/copy/eu/2` (object/epoch/role/region/index). The core (`src/core/*`) never touches Cloudflare APIs. It talks to the outside through `Net` (messages), `NodeStorage` (a durable key-value store with atomic batches), `Clock` and `Rand`, which is why the same code runs in DOs (`src/do.ts`) and in the deterministic simulator (`src/core/sim.ts`).

| piece | file | what it does | where the idea comes from |
|---|---|---|---|
| method classes | `core/define.ts` | `defineElastic`, lattice helpers | CALM / Hydro (`research/prior-art.md` §3); `SYNTHESIS.md` "Lattice Objects" |
| copies | `core/copy.ts` | local reads, local merges, delta buffer, escrow share | Anna's per-key replication; Rust prototype replicas (`experiments/elastic-prototype`) |
| delta gossip | `copy.gossip`, `leader.gossip` | star topology; the leader keeps a versioned delta log and answers each copy with only what it has not seen, or a snapshot if it is too far behind | delta-state CRDTs (Almeida et al., `research/implementation.md` §3) |
| adaptive gossip | `copy.tick` | every 50 ms while busy; with nothing to send, one heartbeat per second | `research/implementation.md` §3: empty RPCs dominate the bill |
| staleness | `copy.op` (read), `leader.behind` | a copy that has not heard from the leader for `maxStalenessMs` syncs before a read, and waits at most a quarter of the bound. Each read reports `sinceSyncMs` and `stalenessMs`, an upper bound on the age of any write it may miss. Every node only measures time on its own clock | Rust prototype, "no backpressure ⇒ unbounded staleness"; limits study B5, B6 |
| routing | `client.ts`, `Replica.hint` | an op carries the router's topology version, and a node that knows a newer one attaches it to the answer. A topology older than `topologyTtlMs` (30 s) is refreshed in the background. A node that did not answer is avoided for 2 s | platform review P5; limits study B2, B13 |
| idempotency keys | `core/keys.ts`, `leader.keyed`, `copy.seek` | a key is stored in the same commit as its op; a possible retry goes to the leader, which asks every copy and has it promise not to run the key later | `reviews/api-and-primitive.md` §3 |
| atomic methods | `Replica.transact`, `core/guard.ts` | read-only views, a copy of what the method returned, a trial join, then one synchronous commit | API review 1–4 |
| versions | `core/schema.ts`, `core/envelope.ts` | see [Changing the state's shape](#changing-the-states-shape) | platform review P1 |
| sleep | `leader.maybeSleep` | without copies, ops or debts the leader stops its timers and its alarm. An idle object is then two hibernated Durable Objects (directory and leader) | limits study B8 |
| backpressure | `core/cpu.ts`, `copy.op` | each object has a virtual CPU and rejects with `overloaded` past `maxQueueMs` of queued work; copies refuse merges past `maxPendingDeltas` unsent deltas; the router tries one other copy if the op did not run | DO's ~1k req/s soft limit; simulation's 1 s shedding rule |
| leader + total order | `core/leader.ts` | exclusive ops run synchronously, numbered by `seq` | Rust prototype leader; Calvin-style sequencing |
| escrow | `core/escrow.ts`, `leader.borrow`, `copy.escrowOp` | tokens are integer ranges; copies spend their share locally, borrow ahead of time at low water, return excess when idle; the leader grants a waiting order whole if it can, and otherwise at most half of what is left; when short it asks holders for half, then for everything, for at most 1 s each; a copy that still cannot fill an order sends it to the leader; borrows carry ids so a retry is idempotent | demarcation protocol / escrow transactions (`research/implementation.md` §4); `SYNTHESIS.md` next step 3 |
| durability | `core/journal.ts`, `core/durable.ts` | every node keeps a redo journal in its own storage; an output gate holds each reply and message until the changes behind it are on disk; group commit | write-ahead logging; DO output gates; `research/implementation.md` §2–4 |
| recovery | `recover()` in each node | reload, then: a leader checks its epoch with the directory before serving, a copy syncs with the leader before serving, the directory resends owed messages | `research/implementation.md` §2 |
| leader handoff | `leader.handoff` | DOs cannot move, so: pre-copy the image to a new DO in the target region, close the gate, drain in-flight ops, record the intent, ship the tail, then seal the old leader, which only forwards from then on; a restart in between resumes the handoff; the new leader answers before it publishes itself, so the pause is one round trip; the directory accepts only newer (epoch, leader generation, version) topologies | pre-copy migration (prototype experiment 3); fenced handoff (`research/implementation.md` §2) |
| policy | `core/policy.ts` | pure function: spawn where *origin* demand ≥ 10 ops/s; scale by utilization; retire quiet regions after 5 s, and copies not heard from for 5 s; spawns run in the background and back off when they fail; move the leader to the RTT-weighted centroid of *exclusive* demand (25% gain, 5 s cooldown) | simulation policy fixes: demand credited to origin; leader follows exclusive ops only |
| continuation shipping | `client.sequence` | a list of steps with ≥ 2 leader-bound steps is shipped to the leader in one round trip; otherwise it runs step by step | simulation: shipping pays off only with ≥ 2 dependent remote steps |
| events + stats | `core/events.ts` | event log (spawn, retire, leader_move, borrow, reclaim, reset); EWMA rates; a 5 s latency window in the router | dashboard contract (`demo/CONTRACT.md`) |
| regions + latency | `core/regions.ts` | 5 regions, RTT matrix (us-east↔eu 80 ms, ↔asia 150 ms, ↔sa 120 ms, same-region 2 ms), `scale` factor; `LOCATION_HINTS` for production | simulation RTT table |
| timers | `core/clock.ts` (`coalescingClock`), `do.ts` | one armed platform timer per DO, shared by the virtual CPU and injected latency; the *callee* sleeps both latency legs; ticks are in-memory timers; a node that owes something also keeps a 5 s alarm, which wakes it after a restart | measured locally: with a few hundred pending timers, workerd fired a 5 ms sleep 800 ms late, and a 50 ms alarm means a storage write per tick |
| deterministic sim | `core/sim.ts` | virtual clock + seeded jitter; lost messages, crashes and restarts, rolling upgrades, clock error; messages are structured-cloned like RPC; the same seed gives the same run | FoundationDB-style simulation testing |

### Durability

**The guarantee.** Once a call has returned `ok`, its effect survives the loss of memory of any node, or of all of them at once, at any time. In detail:

- An acknowledged merge, escrow or exclusive op is in the final state exactly once. No token is lost or sold twice.
- There is never more than one serving leader per epoch, whatever crashes during a handoff.
- A failed op says whether it happened (`ran`). It is not re-run for you.
- Nobody sees a change that a crash can undo, not even in a read.

It assumes that a Durable Object's storage survives and that the platform runs one instance per id, both of which Cloudflare promises. Losing a DO's *storage* is not covered. While a node is down its work waits: exclusive ops and borrows wait for the leader, and a share waits with its copy. There is no failover, because the platform restarts the same object.

**How.** A node changes memory first and logs the change to its journal. The *output gate* (`Journal.release`) then holds every reply and every outgoing message until all changes made before it are on disk. This covers all messages in one place, so no code path can acknowledge first and persist later. Each commit is atomic, so a sale and the spent ticket are stored together or not at all.

| node | keeps on disk | on restart |
|---|---|---|
| leader | state, log of deltas, idempotency keys, escrow bank (pool, minted, what each copy holds and spent, latest grant per copy, applied returns), exclusive `seq`, copy list, handoff progress | gate stays closed until the directory confirms the epoch, or until an interrupted handoff is finished |
| copy | only what nobody else has: its unacknowledged deltas and keys, its promises not to run a key, its share, tokens being returned | fetches a snapshot from the leader before serving (until then it forwards), resends deltas and returns, fetches a grant it may have lost |
| directory | topology, epoch, messages a reset still owes | resends `retire` / `init` until acknowledged |

Not durable, on purpose: demand rates, utilization, and the newest entries of the event log.

**What it costs.** Measured numbers are in [Cost of durability](#cost-of-durability). In short:

- *Rows.* One commit writes one row (more only above 500,000 characters). A write op costs about one row on the copy that serves it, plus a share of the leader's row for the gossip that carries it. Ops that arrive while a commit is in flight share the next one, so rows per op fall as load rises. Reads, idle ticks and heartbeats write nothing. The journal keeps up to 512 log rows and reuses their slots, so it never pays for deletes. A checkpoint replaces the log when the log has outgrown it.
- *Latency.* A write op waits for one commit, sometimes for the rest of the previous one too. A read waits only if its node has a commit pending.
- *Alarms.* Each copy, and a leader that has copies, re-arms its keep-alive alarm every 5 s, which is billed as a row: 17,280 rows per node per day. An idle object has no alarm and no timer.
- *Finished nodes.* A sealed leader, a drained copy and a destroyed object delete their log and keep one small row.
- `config.commitMs` (default 0) adds a group-commit window: fewer rows, more latency. `config.durable: false` keeps everything in memory, as before.

**For hosts.** `Deps.storage` needs `write(rows)`, an atomic and durable batch, next to `get` and `put`. Without it nodes run in memory. After a restart, build the node again and call `wake()` (or just deliver the next message). `Deps.fatal(e)` is called when a write fails: drop the node and rebuild it. `Deps.setTick(ms, keepAlive)`: with `null` hold no timer and no alarm; with `keepAlive` true also bring the node back if it is lost. A node needs a clock and nothing else to keep its deadlines; give the clock an `after()` so that they can be cancelled.

**Untrusted callers.** Whoever can send a node a message can tell it to retire or lend its tokens. On Cloudflare only code with the binding can, and without a `secret` all such code is trusted. On any other host, set `Deps.secret` on every node and `secret` on the client: messages without it are refused with `unauthorized` before anything runs. It is a bearer secret, so it needs a private transport. List two to rotate them; the first is sent, both are accepted.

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

These numbers are from the first durable version. [Cost of round 2](#cost-of-round-2) compares it with the current one.

*Local workerd.* Real Durable Objects and SQLite on one laptop, no injected latency or virtual CPU, closed loop, 4 s per run, median of 3. Other jobs were running on the machine and single runs varied by up to 2.6×, so read these as rough.

| op | clients | ops/s before → after | p50 ms | p99 ms |
|---|---|---|---|---|
| `buy` | 5 | 993 → 753 | 3 → 4 | 39 → 42 |
| `buy` | 50 | 8793 → 1446 | 3 → 18 | 37 → 221 |
| `addTickets` | 5 | 3441 → 788 | 0 → 3 | 6 → 36 |
| `addTickets` | 50 | 6023 → 1433 | 3 → 21 | 142 → 185 |

So saturated local throughput drops by a factor of 4 to 6. All objects share one thread and one disk here, so this says little about the limit of a deployed object.

#### Cost of round 2

Simulated: same mix as above, 2 ms commits, 8 seeds, 5 s after 2 s of warm-up, p50 / p99 in virtual ms. "Before" is commit `da4f8d4`. Reproduce with `bench/sim.ts`.

| offered/s | version | ok/s | `stock` | `join` | `buy` | `addTickets` | rows per write op | messages per op |
|---|---|---|---|---|---|---|---|---|
| 200 | before | 202 | 3.5 / 6 | 5.5 / 8 | 5.5 / 44 | 140 / 718 | 1.41 | 1.25 |
| 200 | after | 203 | 3.5 / 4 | 5.5 / 6 | 5.5 / 47 | 139 / 269 | 1.66 | 1.23 |
| 1000 | before | 1004 | 3.5 / 4 | 5.5 / 6 | 5.5 / 8 | 113 / 551 | 1.08 | 1.05 |
| 1000 | after | 1002 | 3.5 / 4 | 5.5 / 6 | 5.5 / 6 | 124 / 378 | 1.17 | 1.05 |
| 3000 | before | 3007 | 3.7 / 6 | 5.7 / 8 | 5.7 / 54 | 105 / 213 | 1.02 | 1.03 |
| 3000 | after | 3005 | 3.6 / 6 | 5.6 / 7 | 5.6 / 8 | 101 / 213 | 1.04 | 1.03 |

Throughput and medians are unchanged. The tails move with where the leader is and when copies start; the shorter `buy` tail at 3000/s comes from new copies starting with a share that matches their region. The extra rows are not a cost of writes: one leader moved in most runs, and the old one now deletes its log, which is billed as up to 512 rows. Without that the figures are 1.40 and 1.09 at 200/s and 1000/s.

The runtime does more real work per op (views, copies, a trial join). In one side-by-side run on a fairly quiet laptop the whole simulation used 104, 63 and 71 µs per op, against 86, 57 and 50 µs before. That is noisy, and says nothing about a deployed object.

**With a key on every write**, `first: true` costs nothing measurable. Without `first`, merges and escrow ops take 300 to 325 ms at the median, 3.6 to 3.8 messages per op and 4.5 to 6.7 rows per write, because the leader asks every copy (measured at 200 and 1,000 offered ops/s). At 3,000 offered ops/s that overloads the leader: 2,460 ops/s succeed, writes take 1.3 s and reads 200 ms at the median. Use it for retries, not for every call.

### Why escrow makes "buy" local

A plain `buy` would be exclusive: every buyer in Asia pays 150 ms to us-east, and one leader caps throughput at about 1 / (exclusive cost). With escrow the leader hands each copy a range of ticket numbers. A copy sells from its range without asking anyone. It talks to the leader only when it runs low, and then it borrows a batch sized to its recent demand. Two properties carry the whole safety argument:

1. The ranges are disjoint, so no number is sold twice.
2. A number leaves the pool once (granted, or returned and granted again), so sales can never exceed what was minted.

`audit()` checks both, and it checks conservation as well: `pool + Σ shares + sold == minted`. Near sell-out a copy can answer `sold_out` while another region still holds a few tickets. The leader asks every holder for everything it has before it says "exhausted". The answer can still be early by a few tickets that are on their way to a copy. It is never late. If a copy that may hold tickets does not answer, or a copy cannot reach the leader, nobody guesses: the op is refused with `unreachable`, `ran: "no"`. So while a region is cut off with unsold tickets, the others see refusals and not "sold out" at the end.

**A copy that never comes back.** By default those refusals last for ever. With `config.escrow.leaseMs` (off by default, at least twice `idleGossipMs`), a copy sells only within that time of its last contact with the leader. After 1.1 times that time without contact, the leader calls the copy's tickets unsellable, and "sold out" can be said again. `stats().leader.lapsed` counts them.

- It never issues those tickets again, because the copy may have sold some of them and only its disk knows. So a wrong clock can make "sold out" early, but cannot oversell. The price is unsold tickets if the copy is gone for good.
- A copy that comes back gives its unsold tickets back, and they are on sale again.
- A copy that is cut off refuses to sell after `leaseMs`. Without the option it sells its whole share.
- It does not help retries with a key, `fresh` ops or `audit()`: what a dead copy did is unknown, and no lease changes that.

## Tests

`npm test` runs two Vitest projects. All 122 tests pass (113 sim, 9 workers), in 2 to 6 minutes depending on how busy the laptop is. On a busy laptop two workers tests can miss a count of crashes or leader moves; run them again. `SEEDS=n` sets the number of seeds of the randomized harnesses (add `--testTimeout=6000000`).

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
  - round 2 tests (`test/round2.sim.test.ts`, mapped to findings in `REVIEW.md`): bad quantities, throwing and mutating methods, hostile map keys, what `audit()` can detect, object lifecycle, deadlines with a region that hangs, sleep, routing without the directory, honest staleness at any clock error, forged messages. Two more randomized harnesses: a rolling deploy in random order with crashes, loss and leader moves, which checks that no acknowledged write is lost; and clients that retry eagerly with keys through 5% loss, crashes and moves, which checks that every op ran exactly once and its answer never changed.
  - round 3 tests (`test/round3.sim.test.ts`, see `reviews/round1.md`): renamed fields, three versions at once, recovery that fails and is tried again, `leaseMs`, late `destroy`, keys with other arguments;
  - the stress harness (`test/stress.sim.test.ts`): keys, create / destroy / create again, a rolling deploy through three versions with short rollbacks, crashes, lost, late and repeated messages, leader moves, sell-outs and naps, all at once. Each op leaves a mark for every time it ran, so it checks that nothing acknowledged is missing, that nothing ran twice, and that nothing reported as `ran: "no"` ran at all.
- **workers** (`@cloudflare/vitest-plugin`: real workerd, real DOs, RPC and alarms; `test/workers.test.ts`):
  - copies spawn, merges converge and nothing is oversold under 25 concurrent clients;
  - exclusive ops stay linearizable among themselves through 3 leader migrations;
  - objects are aborted mid-flight every 250 ms during a sale, then all at once, and no acknowledged op is missing;
  - after a restart, a copy's alarm alone brings it back to deliver its unsent ops;
  - an idle object holds no timer and no alarm on any of its nodes;
  - looking up an object that does not exist stores nothing, racing creators make one object, and a keyed buy runs once;
  - errors keep their code and `ran` across real RPC;
  - with a secret, only `handle` can be called over RPC, and no caller can give a node another name;
  - a node that cannot recover keeps its alarm.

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
- `w.upgrade(name, def)` restarts one node on other code; assigning `w.def` sets the code of nodes that start later. Together they make a rolling deploy.
- `clockErrorMs: (name) => ms` gives nodes wrong clocks. `w.router()` is another router with an empty cache. `w.ticks` counts timer ticks.
- `w.storage` counts `commits`, `rows` and `chars` written; `w.crashes` counts crashes.
- `config: { durable: false }` turns persistence off.

## Known gaps

- **Failures not covered.** Loss of a DO's storage, and long partitions: a copy that is cut off sells its share and then refuses, and its tokens stay with it until it is back. A leader that restarts while the directory is unreachable stays closed until it answers.
- **Commit latency in production is unknown.** The simulator assumes 2 ms per commit. Nothing has been measured on deployed Durable Objects.
- **Snapshots are whole.** A checkpoint, a handoff and a restarted copy each serialize the full state. Checkpoints are rare enough that the bytes stay proportional to the log, but each one blocks its node while it is encoded.
- **Staleness.** `stalenessMs` is an honest upper bound, but nothing keeps it small: it grows while any copy is out of contact, and is 2^31 ("unknown") for a moment after a restart. `maxStalenessMs` only limits the time since the copy's own last sync. The bound ignores clock *drift* (two clocks that run at different speeds).
- **One dead copy with unsold tokens blocks "sold out"** unless `escrow.leaseMs` is set, and even then its tokens are not sold again. Any dead copy also blocks `fresh` ops, calls with a key that may have been sent before, and a consistent `audit()`, until it is back.
- **A deploy that changes a method's class** has a window: until an old copy hears from the upgraded leader (one gossip), it still runs the method the old way. A key used for a merge just before it became exclusive may be missed in that window too.
- **Idempotence.** Merges are idempotent by construction (cumulative components). Borrows and token returns carry ids and are applied once. The router retries an op only when it knows the op did not run (`retired`, `overloaded`) or the op is a read; after an ambiguous failure (the RPC threw) a buy, join or exclusive op is reported as an error, not re-run. Retries by the caller are deduplicated by key, within the retention limits.
- **Control-plane messages** are idempotent and retried: `retire` and `init` of a reset from the directory's durable outbox, `setTopology` by the leader's tick, `activate` until answered. A copy whose `retire` was lost learns it from its next gossip. If `prepare` is lost the handoff is abandoned, and the policy or the caller tries again. `create` and `reset` throw after 10 s without an answer from the new leader and go on trying in the background.
- **Gossip** is a star through the leader. That is fine for a handful of copies and becomes a bottleneck with many.
- **Defaults are for the demo.** Without options, `elasticObject` injects the latency of the simulated regions and charges 1 ms of virtual CPU per op. In production set `latency: { scale: 0 }` and `locationHints: true`.
- **The directory** is one Durable Object per object, in one region. New routers need it once; if it is down they cannot start. The simulator gives it unlimited capacity.
- **The virtual CPU** models capacity. It does not measure real CPU. Locally every DO shares one workerd thread.
