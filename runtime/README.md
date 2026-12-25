# @elastic-objects/runtime

An **elastic object** is one logical stateful object, hosted on Cloudflare Workers and Durable Objects, that copies itself toward its users when it gets hot. You declare its state as typed fields and its methods as `read`, `merge` or `exclusive`. The runtime decides where each call runs, and generates everything that keeps the copies in step.

This is a research prototype. State is durable: an acknowledged call survives the restart of any node ([details](#durability)). It runs locally with injected inter-region latency. Nothing here has been deployed.

- [CONTRACT.md](CONTRACT.md): what is promised, with the test behind each sentence
- [CHANGELOG.md](CHANGELOG.md): what changed
- [V2-NOTES.md](V2-NOTES.md): how this API differs from the reviewers' sketch, and why

## Quick start

The files below are in [`examples/quick-start/`](examples/quick-start/), and a test keeps the two in step. To run them as they are:

```sh
cd runtime && npm ci
npx vitest run --project sim examples/quick-start
npx wrangler dev -c examples/quick-start/wrangler.jsonc    # then: curl localhost:8787/create ; curl localhost:8787/
```

**In your own project.** The package is not on npm, and it ships TypeScript source. Install it from a clone, with the types that its source needs, and name them in `tsconfig.json` (`"types": ["node", "@cloudflare/workers-types"]`, `"moduleResolution": "bundler"`, and `"skipLibCheck": true`, because the two type packages both declare `console`, `crypto` and `process`):

```sh
npm i ../elastic-objects/runtime
npm i -D @cloudflare/workers-types @types/node typescript vitest wrangler
```

**1. Define the object** (`ticket-sale.ts`):

```ts
import { counter, defineElastic, log, quantity, register } from "@elastic-objects/runtime";

export const TicketSale = defineElastic({
  name: "TicketSale",
  state: { stock: quantity(), released: register(0), sales: log<{ ticketId: number; userId: string }>(), queue: counter() },
  create(s, { tickets }: { tickets: number }) {
    s.stock.put(tickets);
    s.released.set(tickets);
  },
  methods: ({ read, merge, exclusive }) => ({
    stock: read((s) => ({ remaining: s.stock.peek() })),
    join: merge((s, _: { userId: string }) => s.queue.add(1)),
    buy: merge((s, { userId }: { userId: string }) => {
      const ticket = s.stock.take(1);
      if (!ticket) return { soldOut: true } as const;
      s.sales.append({ ticketId: ticket.first, userId });
      return { soldOut: false, ticketId: ticket.first } as const;
    }),
    addTickets: exclusive((s, { n }: { n: number }) => {
      s.stock.put(n);
      s.released.set(s.released.value() + n);
      return { total: s.released.value() };
    }),
  }),
});
```

Annotate the arguments of every method (`{ userId }: { userId: string }`). Without the type TypeScript takes them for `any` and says nothing.

**2. Test it** (`ticket-sale.test.ts`). In Node, with a copy in every region from the start:

```ts
import { simulate } from "@elastic-objects/runtime/test";
import { expect, test } from "vitest";
import { TicketSale } from "./ticket-sale";

test("150 buyers in 5 regions get 100 tickets", async () => {
  const w = simulate(TicketSale, { seed: 1 });
  await w.create("s", { tickets: 100 });
  const out = await Promise.all(Array.from({ length: 150 }, (_, i) => w.get("s", { region: w.regions[i % 5]! }).buy({ userId: `u${i}` })));
  const ids = out.flatMap((r) => (r.soldOut ? [] : [r.ticketId]));
  expect(new Set(ids).size).toBe(100);
  expect((await w.exact("s")).sales.value()).toHaveLength(100);
});
```

| `simulate` returns | |
|---|---|
| `create`, `get`, `destroy`, `admin` | the same client as in a Worker |
| `regions` | the names of the five regions |
| `settle()` | let every copy hear everything |
| `sleep(ms)` | let virtual time pass. It starts near 0, not at today's date, and moves only while a call is waiting |
| `exact(id)` | the state with every write in it. Throws if units are missing |

**3. Host it and call it** (`worker.ts`):

```ts
import { ElasticError } from "@elastic-objects/runtime";
import { elasticClient, elasticObject } from "@elastic-objects/runtime/cloudflare";
import { TicketSale } from "./ticket-sale";

interface Env { TICKETS: DurableObjectNamespace }
export const TicketSaleDO = elasticObject(TicketSale, "TICKETS"); // "TICKETS" is the binding's name
const connect = (env: Env) => elasticClient(TicketSale, env.TICKETS);
let sales: ReturnType<typeof connect> | undefined; // one per isolate

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    sales ??= connect(env);
    const { pathname, searchParams } = new URL(req.url);
    try {
      if (pathname === "/create") return Response.json(await sales.create("show-7", { tickets: 100 })); // again: changes nothing
      const sale = sales.get("show-7", { region: searchParams.get("region") ?? "eu" }); // nothing is sent
      const r = await sale.buy({ userId: "ann" }, { key: req.headers.get("idempotency-key") ?? undefined });
      return Response.json(r.soldOut ? { reason: "sold_out" } : { ticketId: r.ticketId });
    } catch (e) {
      if (e instanceof ElasticError) return Response.json({ code: e.code, ran: e.ran }, { status: e.retryable ? 503 : 500 });
      throw e;
    }
  },
};
```

```jsonc
// wrangler.jsonc
{
  "name": "quick-start",
  "main": "worker.ts",
  "compatibility_date": "2026-07-01",
  "durable_objects": { "bindings": [{ "name": "TICKETS", "class_name": "TicketSaleDO" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["TicketSaleDO"] }]
}
```

| entry point | for |
|---|---|
| `@elastic-objects/runtime` | definitions. Imports nothing of Cloudflare's, so a unit test can load the file |
| `.../cloudflare` | `elasticObject`, `elasticClient` |
| `.../test` | `simulate`, `explore` |
| `.../core` | adapters that host the runtime elsewhere, such as `adapters/rivet` |

## Concepts

### Methods

| class | runs on | may | good for |
|---|---|---|---|
| `read` | nearest copy | look | anything that may be a little old |
| `merge` | nearest copy | look, and write what commutes: add, append, raise, take, put | purchases, votes, heartbeats |
| `exclusive` | the one leader, one at a time | everything | claims, unique names, "only if still open" |

Which to choose: `AGENTS.md`, "Classifying a method". A method is synchronous and atomic. If it throws, nothing happened. It must have no effect outside its handles, because one that takes units may run more than once before it counts. Do not catch errors around a `take`.

The context `ctx` has `now` (the clock of the machine), `region` (the caller's) and `key` (the caller's idempotency key, if any). Reads also get `sinceSyncMs` and `stalenessMs`.

### Fields

| field | holds | read | merge adds | exclusive adds |
|---|---|---|---|---|
| `quantity({ typicalTake? })` | a total that never goes below zero: stock, budget, seats | `peek` | `take(n)`, `put(n)` | |
| `counter()` | a sum, negative amounts allowed | `peek` | `add(n)` | |
| `max(floor = 0)` | the highest value seen | `peek` | `raise(n)` | |
| `set<T>()` | strings or numbers, grow-only | `peek`, `peekHas`, `peekSize` | `add(v)` | |
| `log<T>()` | records, each kept once, in no fixed order | `peek`, `peekSize` | `append(v)` | `dropWhile(test)` |
| `register(initial)` | one value | `peek` | | `value`, `set` |
| `table<Row>()` | rows by string key | `peek(key)`, `peekEntries` | | `get`, `entries`, `set`, `delete` |
| `each(field)` | one counter, max, set, log or `each` per string key | `at(key)`, `peekEntries` | | |

**`value()` and `get()` are exact, and exist only where they can be. `peek()` may be behind.** So `exclusive((s) => s.votes.value() > 900)` does not compile, because votes arrive at the leader late. This does:

```ts
exclusive({ sees: "acknowledged" }, (s) => s.votes.value() > 900)   // asks every copy first: one round trip to the farthest
```

With `sees`, `value()` works on every field, quantities included. `sees` cannot be combined with `key`.

`dropWhile(test)` makes a log forget its oldest records: those that each copy appended are looked at from the oldest on, until `test` says no. It suits an expiry time. Nothing else but `table` rows can be removed: counters, sets and the keys of `each` stay.

A field never changes its kind. Records and rows may hold what JSON can, plus `Map`, `Set`, `Date`, `bigint`, `Uint8Array`, `undefined` and non-finite numbers. What a handle returns is read-only: to change a row, `set` a changed copy (`{ ...row, done: true }`). A method returns plain values, not a handle and not what `take` returned. Any string works as a key, `__proto__` included.

### Quantities

`take(n)` returns the units, or null if the object does not have `n` free. `first` is the serial of the first one: a ticket number that no other call ever gets. Copies hold a share and take from it without asking anyone; when it runs low they borrow more. An object can have several quantities, and one method can take from more than one: all of it happens, or none.

```ts
const seat = s.seats.take(1);
const paid = s.credit.take(price);
if (!seat || !paid) throw new Error("no deal");   // both go back
```

`put(n)` adds units: new stock, a refund, an unused reservation. The method that puts them cannot take them itself. Set `typicalTake` if one take is usually more than a few units (cents, for example). It sizes the shares.

### Budgets that refill, and reservations that expire

There is no built-in support for either, because an object has no timer. Both can be written with a method that somebody must call, such as a cron trigger or a caller who was refused:

```ts
// once per window; unused budget does not carry over
refill: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
  const w = Math.floor(ctx.now / 60_000);
  if (w <= s.window.value()) return;
  s.window.set(w);
  s.budget.put(Math.max(0, s.limit.value() - s.budget.value()));
}),
```

A reservation is a `take` plus a record of it. Settling it and letting it expire compete, so both are exclusive, and both cost a round trip to the farthest copy. `reviews/round2/spend-budget.ts` in the repository is a complete example with holds, a refill and a sweep, tested in the simulator.

### What the types cannot catch

A merge may still *decide* from a `peek()`: `if (!s.sales.peek().includes(user)) s.stock.take(1)` lets one user buy twice from two regions. `explore` finds that:

```ts
const r = await explore(TicketSale, {
  params: { tickets: 5 },
  calls: { buy: (rand) => ({ userId: `u${Math.floor(rand() * 3)}` }), addTickets: () => ({ n: 1 }) },   // few values, so that calls meet
  rule: (s) => s.sales.value().length + s.stock.value() === s.released.value(),                        // optional
});
expect(r.report).toBe("");
```

It runs every pair of methods on two copies that do not see each other and compares the result with both orders, then plays random calls on the simulator and checks `rule`. `r.failures` holds the shortest calls that show a problem. `r.notes` lists answers that no order gives, which is normal for a merge that reports a `peek()`. `r.needKey` lists the methods whose callers need a key to retry. It cannot prove that a definition is right.

## Operations

### Objects and their life

| call | what it does |
|---|---|
| `create(id, params)` | makes the object unless it exists, and returns `{ created }`. Repeat it, race it, retry it: nothing is erased. Bad parameters are refused before anything is made |
| `get(id, { region })` | the object's methods. `region` is where the caller is |
| `destroy(id)` | stops the leader and every copy, removes the object, and returns `{ destroyed, silent }`. After that no call to it is answered, whatever route the caller has. The exception is a node listed in `silent`: it could not be reached, and what it accepts until it is back is lost. If the leader is in `silent`, a copy that it had just started may be missing from the list. Nodes keep only a tombstone, which fences late messages. It takes a round trip to the farthest copy, and up to about 15 s if nodes do not answer |
| `admin(id)` | `audit()`, `stats()`, `topology()`, `moveLeader(region)` and `reset(params)`, which **erases** a live object and, like `destroy`, returns `silent`: the old nodes that did not confirm that they stopped. For operators, tests and dashboards; not part of the contract |

An id is any non-empty string of up to 256 characters. `config.home` is part of an object's address: changing it makes existing objects unreachable.

### When a call fails

Every failure is thrown as an `ElasticError` with `code`, `ran` and `retryable`.

- `ran: "no"`: nothing happened. `retryable` is true if the same call may work later.
- `ran: "unknown"`: the answer was lost or late, and the call may have run. Here `retryable` is true only if repeating it cannot do harm: a read, or a call with a key.

| code | ran | meaning |
|---|---|---|
| `overloaded` | no | too much queued work, or no room to remember another key (`unknown` if an earlier attempt may have run) |
| `retired` | no | the route was stale twice |
| `unreachable` | either | a node that had to answer did not |
| `timeout` | unknown | the deadline passed (`timeoutMs`, default 10 s) |
| `not_found` | no | never created, or destroyed. `unknown` if the object was replaced while the call was being repeated |
| `bad_argument` | no | not a whole number of units, an unknown region, a value state cannot hold, a key used for another call |
| `threw` | no | your method threw. Its changes were discarded |
| `unknown_op`, `version` | no | the caller and the node, or two nodes, run code that does not fit together |
| `unauthorized` | no | the secret is missing or wrong |
| `storage` | no | the node could not read its disk |

With a key, any of these can come with `ran: "unknown"`: an earlier attempt of the same call may have run.

Every message between nodes has a deadline too (`rpcTimeoutMs`, 3 s), so a region that hangs holds up neither purchases, spawns nor leader moves elsewhere. A call that waits 3 s for a leader that is moving or restarting is refused with `ran: "no"`.

### Retrying safely

```ts
await sale.buy(args, { key });                        // runs at most once, however often it is sent
await sale.buy(args, { key, first: attempt === 1 });  // the same, and the first attempt is as fast as without a key
```

Calls with the same key run at most once, across copies, leader moves and restarts, and get the same answer. **After a lost answer the router repeats a keyed call by itself**, up to 5 attempts within the deadline. It never repeats a write without a key. A call that failed with `ran: "no"` does not use up its key.

- **Same key, same arguments.** A key that comes back with another method or other arguments is refused as `bad_argument`, if the leader has heard of it: a merge that a copy has not reported yet is not looked up for an exclusive call. Leave out what changes between attempts, such as a timestamp.
- **Without `first`** the leader runs the call, after asking every copy whether it has seen the key. That costs a round trip to the leader and one to the farthest copy, and a row on every copy. (Exclusive calls go to the leader anyway, so for them a key is free. If `version` is above 1, the leader first asks copies that have not yet shown that they run the same version.) If a copy does not answer, the result is `ran: "unknown"` and the call does not run. This is the default, because it is right even if you do not know whether the key was used.
- **With `first: true`** you promise that the key was never sent before. The nearest copy runs the call at once.
- **Retention.** An object remembers a key for 10 minutes (`keys.ttlMs`), or until it has more than 20,000 (`keys.max`), but **never for less than 20 s** (twice `opTimeoutMs`). The router repeats a call for at most `opTimeoutMs`, so its own repeats always find the key. If 20,000 keys are younger than that, further calls with a new key are refused as `overloaded`. So one object takes about 1,000 new keys a second; raise `keys.max` for more, at a cost in memory, checkpoints and leader moves.
- **Later than that** a retry runs again: after 10 minutes, or sooner above 33 keyed writes a second (at 1,000 a second after 20 s). `stats().leader.keys.evicted` counts keys dropped before their 10 minutes. A single message that the network delivers more than `opTimeoutMs` after it was sent can also find its key gone. Keys belong to one life of an object.
- **Every node and router needs the same `opTimeoutMs`**, because the 20 s are computed from it.

### Changing a definition

During a rolling deploy, copies and leader run different versions. Every message and checkpoint says which fields its sender has, and of what kind.

| change | what to do |
|---|---|
| add a field or a method | nothing. A copy that is upgraded before the leader keeps writes to a new field on its own disk, and delivers them once the leader is upgraded. Until then other copies do not see them, and `audit()` is not `consistent` |
| remove a field | raise `version` and list it: `removed: ["oldName"]`. Its content is dropped, units of a quantity included. Never use the name again |
| rename a field | raise `version` and say `renamed: { newName: "oldName" }`, or a list if it had several names, because a deploy may skip a version. Not for a `quantity`: copies hold units under its name |
| change a method's class | raise `version`. A router on older code that takes a write for a read is refused (`version`), because it would repeat the call |
| forget to say any of this | state with a field that is neither known, renamed nor removed is refused, and nothing is lost |
| change a field's kind | give it a new name. The old state is refused, not converted |
| change what a record or row holds | the runtime does not look inside. Make methods accept both shapes |

After `version` was raised, copies that are older than their leader forward every call to it and hand back their units, and copies that are newer keep their writes until the leader is upgraded. Rolling back past data that old code cannot read is refused with `version`, `ran: "no"`. Deploy the newer code again.

**Releases of the runtime itself.** An object written by runtime 0.1 or 0.2 is refused, not converted: every call fails with `version`, `ran: "no"`, and its data stays as it is on disk. There is no migration tool. That is acceptable only because nothing was ever deployed on those releases. From 0.3 on, a change of the journal format needs a migration.

### Audit

`admin(id).audit()` returns the state and where every unit is, as one consistent snapshot. The runtime counts taken units itself. For each quantity it checks that `pool + Σ shares + spent == minted`, that no unit is in two places, and that the `quantity` in the state shows as many units left as the books. `shares` counts units in flight (`inTransit` says how many), and `unissued` counts units that a copy has put and the leader has not heard of. Calls at the leader pause meanwhile, for one round trip to the farthest copy. `consistent` is `false` if anything is wrong: `missing` names copies that did not answer, and `problems` says the rest in words.

### Untrusted callers

Whoever can send a node a message can tell it to retire or lend its units. On Cloudflare only code with the binding can, and without a `secret` all such code is trusted. On any other host, set `secret` on every node and on the client: messages without it are refused with `unauthorized` before anything runs. It is a bearer secret, so it needs a private transport. List two to rotate them; the first is sent, both are accepted.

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
| definitions | `core/elastic.ts`, `core/fields.ts` | `defineElastic`: each kind of field brings its join, its deltas and its handles; the result is compiled to an `ElasticDef` (`core/define.ts`), a state with a join and methods in three classes, which is all the rest of the runtime knows | `reviews/api-and-primitive.md`; CALM / Hydro (`research/prior-art.md` §3) |
| callers | `core/typed.ts` | typed stubs over the router | the same review |
| copies | `core/copy.ts` | local reads, local merges, delta buffer, escrow share | Anna's per-key replication; Rust prototype replicas (`experiments/elastic-prototype`) |
| delta gossip | `copy.gossip`, `leader.gossip` | star topology; the leader keeps a versioned delta log and answers each copy with only what it has not seen, or a snapshot if it is too far behind | delta-state CRDTs (Almeida et al., `research/implementation.md` §3) |
| adaptive gossip | `copy.tick` | every 50 ms while busy; with nothing to send, one heartbeat per second | `research/implementation.md` §3: empty RPCs dominate the bill |
| staleness | `copy.op` (read), `leader.behind` | a copy that has not heard from the leader for `maxStalenessMs` syncs before a read, and waits at most a quarter of the bound. Each read reports `sinceSyncMs` and `stalenessMs`, an upper bound on the age of any write it may miss. Every node only measures time on its own clock | Rust prototype, "no backpressure ⇒ unbounded staleness"; limits study B5, B6 |
| routing | `client.ts`, `Replica.hint` | an op carries the router's topology version, and a node that knows a newer one attaches it to the answer. A topology older than `topologyTtlMs` (30 s) is refreshed in the background. A node that did not answer is avoided for 2 s | platform review P5; limits study B2, B13 |
| idempotency keys | `core/keys.ts`, `leader.keyed`, `copy.seek` | a key is stored in the same commit as its op; a possible retry goes to the leader, which asks every copy and has it promise not to run the key later | `reviews/api-and-primitive.md` §3 |
| atomic methods | `Replica.transact`, `core/guard.ts` | read-only views, a copy of what the method returned, a trial join, then one synchronous commit | API review 1–4 |
| versions | `core/schema.ts`, `core/envelope.ts` | see [Changing a definition](#changing-a-definition) | platform review P1 |
| sleep | `leader.maybeSleep` | without copies, ops or debts the leader stops its timers and its alarm. An idle object is then two hibernated Durable Objects (directory and leader) | limits study B8 |
| backpressure | `core/cpu.ts`, `copy.op` | each object has a virtual CPU and rejects with `overloaded` past `maxQueueMs` of queued work; copies refuse merges past `maxPendingDeltas` unsent deltas; the router tries one other copy if the op did not run | DO's ~1k req/s soft limit; simulation's 1 s shedding rule |
| leader + total order | `core/leader.ts` | exclusive ops run synchronously, numbered by `seq` | Rust prototype leader; Calvin-style sequencing |
| quantities (escrow) | `core/escrow.ts` (`Till`), `leader.borrow`, `copy.serveMerge` | each quantity has its own serials and books; units ("tokens" below and in the code) are integer ranges. A method takes from a till; if there is too little the run is thrown away, the node fetches more and runs the method again. A `put` on a copy is counted there as a running total, and the leader gives the units their serials when it hears of it. Copies spend their share locally, borrow ahead of time at low water, return excess when idle; the leader grants a waiting order whole if it can, and otherwise at most half of what is left; when short it asks holders for half, then for everything, for at most 1 s each; a copy that still cannot fill an order sends it to the leader; borrows carry ids so a retry is idempotent | demarcation protocol / escrow transactions (`research/implementation.md` §4); `SYNTHESIS.md` next step 3 |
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

- An acknowledged merge or exclusive op is in the final state exactly once. No token is lost or sold twice.
- There is never more than one serving leader per epoch, whatever crashes during a handoff.
- A failed op says whether it happened (`ran`). It is re-run for you only if it has a key.
- Nobody sees a change that a crash can undo, not even in a read.

It assumes that a Durable Object's storage survives and that the platform runs one instance per id, both of which Cloudflare promises. Losing a DO's *storage* is not covered. While a node is down its work waits: exclusive ops and borrows wait for the leader, and a share waits with its copy. There is no failover, because the platform restarts the same object.

**How.** A node changes memory first and logs the change to its journal. The *output gate* (`Journal.release`) then holds every reply and every outgoing message until all changes made before it are on disk. This covers all messages in one place, so no code path can acknowledge first and persist later. Each commit is atomic, so a sale and the spent ticket are stored together or not at all.

| node | keeps on disk | on restart |
|---|---|---|
| leader | state, log of deltas, idempotency keys, escrow bank (for each quantity: pool, minted, what each copy holds, spent and put; latest grant per copy, applied returns), exclusive `seq`, copy list, handoff progress | gate stays closed until the directory confirms the epoch, or until an interrupted handoff is finished |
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

These numbers and those of round 2 are from the earlier API. The engine underneath is the same, except that `buy` is now a merge; see [Cost of the typed API](#cost-of-the-typed-api).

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

#### Cost of the typed API

Simulated, side by side on the same busy laptop: `bench/sim.ts`, 8 seeds, 2 ms commits, p50 / p99 in virtual ms. "Before" is commit `f0304ee`.

| offered/s | version | `stock` | `join` | `buy` | `addTickets` | rows per write op | messages per op | real CPU per op |
|---|---|---|---|---|---|---|---|---|
| 200 | before | 3.5 / 4 | 5.5 / 6 | 5.5 / 47 | 139 / 269 | 1.66 | 1.23 | 136 µs |
| 200 | after | 3.5 / 4 | 5.5 / 6 | 5.5 / 23 | 107 / 225 | 1.49 | 1.23 | 147 µs |
| 1000 | before | 3.5 / 4 | 5.5 / 6 | 5.5 / 6 | 124 / 378 | 1.17 | 1.05 | 88 µs |
| 1000 | after | 3.5 / 4 | 5.5 / 6 | 5.5 / 6 | 111 / 341 | 1.15 | 1.05 | 89 µs |
| 3000 | before | 3.6 / 6 | 5.6 / 7 | 5.6 / 8 | 101 / 213 | 1.04 | 1.03 | 93 µs |
| 3000 | after | 3.6 / 6 | 5.6 / 8 | 5.6 / 8 | 107 / 336 | 1.07 | 1.03 | 117 µs |

Nothing that matters changed. `addTickets` depends on where the leader happens to be, and the CPU figure is noisy. After review round 2 the same benchmark (2 seeds) gave the same simulated latencies, rows and messages as before it.

### Why a quantity makes "buy" local

An ordinary `buy` would be exclusive: every buyer in Asia pays 150 ms to us-east, and one leader caps throughput at about 1 / (exclusive cost). With a quantity the leader hands each copy a range of ticket numbers. A copy sells from its range without asking anyone. It talks to the leader only when it runs low, and then it borrows a batch sized to its recent demand. Two properties carry the whole safety argument:

1. The ranges are disjoint, so no number is sold twice.
2. A number leaves the pool once (granted, or returned and granted again), so sales can never exceed what was minted.

Near sell-out a copy can answer `sold_out` while another region still holds a few tickets. The leader asks every holder for everything it has before it says "exhausted". The answer can still be early by a few tickets that are on their way to a copy. A copy that was told "exhausted" also repeats that for 100 ms (`escrow.exhaustedBackoffMs`), even if tickets were added meanwhile. It is never late. If a copy that may hold tickets does not answer, or a copy cannot reach the leader, nobody guesses: the op is refused with `unreachable`, `ran: "no"`. So while a region is cut off with unsold tickets, the others see refusals and not "sold out" at the end.

**A copy that never comes back.** By default those refusals last for ever. With `config.escrow.leaseMs` (off by default, at least twice `idleGossipMs`), a copy sells only within that time of its last contact with the leader. After 1.1 times that time without contact, the leader calls the copy's tickets unsellable, and "sold out" can be said again. `stats().leader.lapsed` counts them.

- It never issues those tickets again, because the copy may have sold some of them and only its disk knows. So a wrong clock can make "sold out" early, but cannot oversell. The price is unsold tickets if the copy is gone for good.
- A copy that comes back gives its unsold tickets back, and they are on sale again.
- A copy that is cut off refuses to sell after `leaseMs`. Without the option it sells its whole share.
- It does not help retries with a key, `sees: "acknowledged"` or `audit()`: what a dead copy did is unknown, and no lease changes that.

## Tests

`npm test` runs two Vitest projects: 205 tests in the simulator and 10 in workerd, all passing. `npm run typecheck` also runs the type tests (`test/types.ts`): 40 mistakes that must not compile, among them the ten of the API review. `SEEDS=n` sets the number of seeds of the randomized harnesses (add `-- --testTimeout=60000000`). On a busy laptop two workers tests can miss a count of crashes or leader moves; run them again.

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
  - round 4 tests (`test/round4.sim.test.ts`, see `reviews/round2.md`): keys under pressure, stale routers, skipped versions, refunds that could not be reported, `dropWhile`, and a randomized harness that compacts at random moments under loss, repeated gossip, crashes and leader moves;
  - round 5 tests (`test/round5.sim.test.ts`, see `reviews/round3.md`): a late report after a compaction, a copy that missed many leader moves, `destroy` while the leader is down, a full key table after a class change, units of a removed quantity;
  - the quick start above, and that this file still shows it;
  - the typed API (`test/v2.sim.test.ts`): every field and handle, generated joins, two quantities under loss, crashes and leader moves, the router's own retries, a rolling deploy that adds, renames and removes fields, `simulate` and `explore`;
  - the contract (`test/contract.sim.test.ts`): every sentence of `CONTRACT.md` names a test that exists, and the ones nothing else covers are tested here;
  - round 6 tests (`test/round6.sim.test.ts`): what the stress harness found by itself;
  - the stress harness (`test/stress.sim.test.ts`, `test/stress/`): one object with every kind of field and every class of method, in three versions. Each seed draws its own mix of faults (crashes, also at the moment of a given message; lost, late, repeated and slow messages; nodes that are cut off; failed reads and writes of the disk), schedules (leader moves, copies that come and go, compactions, a rolling deploy with rollbacks, create / destroy / reset, naps) and sizes (logs, journal rows, key tables), and runs in about a second. Every run of a method leaves its order and its id in the state. So any snapshot can be checked against a small sequential model (`test/stress/model.ts`): what a read sees, what an exact method sees, and the final state.
- **mutants** (`npm run mutants`, `mutants/`): 158 hand-written defects, one at a time, each against the stress harness. See [Mutants](#mutants).
- **workers** (`@cloudflare/vitest-plugin`: real workerd, real DOs, RPC and alarms; `test/workers.test.ts`):
  - copies spawn, merges converge and nothing is oversold under 25 concurrent clients;
  - exclusive ops stay linearizable among themselves through 3 leader migrations;
  - objects are aborted mid-flight every 250 ms during a sale, then all at once, and no acknowledged op is missing;
  - after a restart, a copy's alarm alone brings it back to deliver its unsent ops;
  - an idle object holds no timer and no alarm on any of its nodes;
  - looking up an object that does not exist stores nothing, racing creators make one object, and a keyed buy runs once;
  - the typed client gives the same results, refusals and replays over real RPC;
  - errors keep their code and `ran` across real RPC;
  - with a secret, only `handle` can be called over RPC, and no caller can give a node another name;
  - a node that cannot recover keeps its alarm.

### Mutants

A test suite is worth what it notices. `mutants/curated.mjs` lists edits that each break one mechanism: a dropped fence, a skipped journal entry, a joined snapshot, a forgotten key. `npm run mutants` applies them one at a time to a copy of the source in the temporary directory and runs the stress harness on it.

```sh
npm run mutants                              # a subset, a few minutes
npm run mutants -- --all                     # all of them
npm run mutants -- --only no-fence --seeds 100
npm run mutants -- --all --suite tests       # against all other simulator tests
npm run mutants -- --auto 60                 # generated mutants; many of them change nothing that matters
npm run mutants -- --check                   # does every mutant still apply?
```

It fails if a mutant survives that `mutants/known.mjs` does not explain. If you change the runtime and a mutant no longer applies, rewrite the mutant. If you add a mechanism, add a mutant that removes it. The results are in `plan/assurance.md`.

The randomized harness found one real bug during development. A client-forced handoff raced the leader's own control loop: two handoffs ran at once, and a copy registered on a sealed leader lost acknowledged sales. Control actions now run under one lock.

### The engine's simulator

`simulate` is a thin layer over `SimWorld` (`src/core/sim.ts`), which the runtime's own tests use directly. It is not exported from the package.

```ts
const w = new SimWorld(TicketSale.core, { seed: 7, storageMs: 2 }); // storageMs: virtual ms per commit (an assumption)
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
- **One dead copy with unsold tokens blocks "sold out"** unless `escrow.leaseMs` is set, and even then its tokens are not sold again. Any dead copy also blocks `sees: "acknowledged"`, calls with a key that may have been sent before, and a consistent `audit()`, until it is back.
- **A deploy that changes a method's class** has a window: until an old copy hears from the upgraded leader (one gossip), it still runs the method the old way.
- **Idempotence.** Merges are idempotent by construction (cumulative components). Borrows and token returns carry ids and are applied once. The router repeats a call when it knows that it did not run (`retired`, `overloaded`), when it is a read, or when it has a key; after an ambiguous failure an unkeyed write is reported as an error, not re-run. Keys work within the retention limits.
- **Control-plane messages** are idempotent and retried: `retire` and `init` of a reset from the directory's durable outbox, `setTopology` by the leader's tick, `activate` until answered. A copy whose `retire` was lost learns it from its next gossip. If `prepare` is lost the handoff is abandoned, and the policy or the caller tries again. `create` and `reset` throw after 10 s without an answer from the new leader and go on trying in the background.
- **Some state only grows.** Logs shrink by `dropWhile`. The leader drops markers of deleted rows and merges the slots of finished copies by itself (every 2,000 changes, if at least 64 entries and a tenth of the state go; each copy then fetches the whole state once). Sets, and keys of `each`, are never removed.
- **Compaction is per object and whole.** It looks at the full state in one step, which blocks the leader while it runs: 82 ms for 300,000 entries and 229 ms for 900,000 (one run in Node on a laptop, without the checkpoint that follows).
- **Every leader move leaves a sealed leader behind.** It forwards for ever and keeps one row. A copy that was away for many moves goes through all of them until they have learned a shorter way.
- **Serials are finite.** A quantity can issue 2^53 units in its life. Units put on a copy beyond that are dropped, with a `warn` event.
- **Two copies may add the floats of a counter in different orders**, and so differ in the last bit. Use whole numbers for money.
- **Gossip** is a star through the leader. That is fine for a handful of copies and becomes a bottleneck with many.
- **Defaults are for the demo.** Without options, `elasticObject` injects the latency of the simulated regions and charges 1 ms of virtual CPU per op. In production set `latency: { scale: 0 }` and `locationHints: true`.
- **The directory** is one Durable Object per object, in one region. New routers need it once; if it is down they cannot start. The simulator gives it unlimited capacity.
- **The virtual CPU** models capacity. It does not measure real CPU. Locally every DO shares one workerd thread.
