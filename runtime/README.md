# @elastic-objects/runtime

An **elastic object** is one logical stateful object, hosted on Cloudflare Workers and Durable Objects, that copies itself toward its users when it gets hot. You sort each method into one of four classes, and the runtime decides where each call runs:

| class | runs on | consistency | example |
|---|---|---|---|
| `read` | nearest copy | bounded staleness (`stalenessMs` is reported) | `stock` |
| `merge` | nearest copy, gossiped to the rest | converges (state is a lattice) | `join` the queue |
| `exclusive` | the one leader | linearizable | `addTickets` |
| `escrow` | nearest copy, against its share of tokens | never oversells | `buy` |

This is a research prototype (about 2,100 lines of TypeScript, including the simulator). It runs locally with injected inter-region latency. Nothing here has been deployed.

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

## Rules for the object author

- State is a **join-semilattice**: every field only grows, and `join` is a pointwise max or union. `join(into, from)` may mutate `into`. It must not keep references to mutable parts of `from`.
- A merge returns a **delta**, never an increment. For a counter, send this replica's new cumulative count, `{[ctx.replica]: n + 1}`. A replayed delta then cannot double count.
- An exclusive op returns `{ result, delta }`. It needs the leader's total order to make its *decision*. Its state change is still a lattice delta, which then gossips like any other.
- The runtime cannot check commutativity (neither can the Blood compiler; see `blood/`). The property tests in `test/` are the check.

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

Each node is a Durable Object of the same class. Its role and region are encoded in its name, for example `TicketSale/3/copy/eu/2` (object/epoch/role/region/index). The core (`src/core/*`) never touches Cloudflare APIs. It talks to the outside through `Net` (messages), `Clock` and `Rand`, which is why the same code runs in DOs (`src/do.ts`) and in the deterministic simulator (`src/core/sim.ts`).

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
| leader handoff | `leader.handoff` | DOs cannot move, so: pre-copy the image to a new DO in the target region, close the gate, drain in-flight ops, ship the tail, then seal the old leader, which only forwards from then on; the directory accepts only newer (epoch, version) topologies | pre-copy migration (prototype experiment 3); fenced handoff (`research/implementation.md` §2) |
| policy | `core/policy.ts` | pure function: spawn where *origin* demand ≥ 10 ops/s; scale by utilization; retire quiet regions after 5 s; move the leader to the RTT-weighted centroid of *exclusive* demand (25% gain, 5 s cooldown) | simulation policy fixes: demand credited to origin; leader follows exclusive ops only |
| continuation shipping | `client.sequence` | a list of steps with ≥ 2 leader-bound steps is shipped to the leader in one round trip; otherwise it runs step by step | simulation: shipping pays off only with ≥ 2 dependent remote steps |
| events + stats | `core/events.ts` | event log (spawn, retire, leader_move, borrow, reclaim, reset); EWMA rates; a 5 s latency window in the router | dashboard contract (`demo/CONTRACT.md`) |
| regions + latency | `core/regions.ts` | 5 regions, RTT matrix (us-east↔eu 80 ms, ↔asia 150 ms, ↔sa 120 ms, same-region 2 ms), `scale` factor; `LOCATION_HINTS` for production | simulation RTT table |
| timers | `core/clock.ts` (`coalescingClock`), `do.ts` | one armed platform timer per DO, shared by the virtual CPU and injected latency; the *callee* sleeps both latency legs; ticks are in-memory timers with a 5 s keep-alive alarm | measured locally: with a few hundred pending timers, workerd fired a 5 ms sleep 800 ms late, and a 50 ms alarm means a storage write per tick |
| deterministic sim | `core/sim.ts` | virtual clock + seeded jitter; messages are structured-cloned like RPC; the same seed gives the same run | FoundationDB-style simulation testing |

### Why escrow makes "buy" local

A plain `buy` would be exclusive: every buyer in Asia pays 150 ms to us-east, and one leader caps throughput at about 1 / (exclusive cost). With escrow the leader hands each copy a range of ticket numbers. A copy sells from its range without asking anyone. It talks to the leader only when it runs low, and then it borrows a batch sized to its recent demand. Two properties carry the whole safety argument:

1. The ranges are disjoint, so no number is sold twice.
2. A number leaves the pool once (granted, or returned and granted again), so sales can never exceed what was minted.

`audit()` checks both, and it checks conservation as well: `pool + Σ shares + sold == minted`. Near sell-out a copy can answer `sold_out` while another region still holds a few tickets. The leader reclaims before it says "exhausted", but the answer can still be early by a few tickets. It is never late.

## Tests

`npm test` runs two Vitest projects. All 25 tests pass, in about 10 s.

- **sim** (Node, deterministic, virtual time; `test/sim.test.ts`, `test/policy.test.ts`):
  - a ticket sale sells exactly the stock, from every region, with no duplicates, and conserves tokens;
  - **no oversell under concurrent buys** across 5 regions, on 10 seeds with varying chunk sizes;
  - `addTickets` mints non-colliding numbers;
  - **concurrent resets mint once**;
  - **merges converge** on every copy after quiescence;
  - **exclusive ops are linearizable across 5 leader migrations with ops in flight**. The check replays in `seq` order and also checks real-time order;
  - the leader follows exclusive ops and not reads;
  - a **seeded randomized harness** (random mix, regions, latency scale, gossip interval, chunk size and forced moves) holds every invariant on 20 seeds. It also passed on 150 seeds with `SEEDS=150`, and the same seed replays the same run;
  - the policy has unit tests;
  - adversarial tests from review (`test/review.sim.test.ts`, see `REVIEW.md`): a handoff while copies are idle and behind, a reset during a handoff, repeated leader moves during a sell-out, copies retiring mid-borrow, lost gossip / borrow / release / activate messages (the simulator can drop a request or a reply), and a randomized harness with 3% of data-path messages lost.
- **workers** (`@cloudflare/vitest-plugin`: real workerd, real DOs, RPC and alarms; `test/workers.test.ts`):
  - copies spawn, merges converge and nothing is oversold under 25 concurrent clients;
  - exclusive ops stay linearizable through 3 leader migrations.

The randomized harness found one real bug during development. A client-forced handoff raced the leader's own control loop: two handoffs ran at once, and a copy registered on a sealed leader lost acknowledged sales. Control actions now run under one lock.

## Known gaps

- **Durability.** Node state lives in DO memory. Only the directory's epoch is persisted. An evicted leader loses the sale. Ticking alarms keep active nodes resident, but a real version needs SQLite checkpoints, a per-writer durable outbox and recovery (`research/implementation.md` §2–4).
- **Failures.** The tests cover reordering, latency and lost messages (request or reply), but not crashes or partitions. If a copy dies, its unsent deltas and its share are lost. The share loss makes the sale undersell, never oversell.
- **Fencing.** Handoff is fenced inside the protocol (seal + forward, epoch/version CAS at the directory). It does not survive a crash mid-handoff (research §2, "stall exclusives").
- **Staleness.** The bound is best effort, measured on one clock, which is exact locally. Across machines it needs the frontier-based scheme in research §3.
- **Idempotence.** Merges are idempotent by construction (cumulative components). Borrows and token returns carry ids and are applied once. The router retries an op only when it knows the op did not run (`retired`, `overloaded`) or the op is a read; after an ambiguous failure (the RPC threw) a buy, join or exclusive op is reported as an error, not re-run. Client-level retries are still not deduplicated.
- **Control-plane messages** (`setTopology`, `init`, `retire`, `prepare`) are not retried. A lost one leaves routing stale or a zombie node; see `REVIEW.md`.
- **Gossip** is a star through the leader. That is fine for a handful of copies and becomes a bottleneck with many.
- **The virtual CPU** models capacity. It does not measure real CPU. Locally every DO shares one workerd thread.
