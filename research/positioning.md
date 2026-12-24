# Where elastic objects fit, and how they could reach users

Research date: 2026-12-24. Prices and product facts come from the linked pages on that date. **Unverified** marks anything we could not confirm. Agents as a use case are covered in `examples/`, not here.

## Summary

1. **Cloudflare is building the `read` class itself.** The open-source Workers runtime has an experimental `ctx.configureReadReplication({ mode: "auto" })` for Durable Objects, and a Cloudflare pull request from April 2026 refers to the time ["before read replication becomes generally available"](https://github.com/cloudflare/workerd/pull/6649). A pitch built on "regional read copies" has a short life.
2. **The open space is writes to one hot key:** mergeable writes, and above all escrow (selling from a local share without overselling). We found no mainstream stateful-serverless platform that offers either as a method type.
3. **The core can leave Cloudflare.** It runs unmodified on Rivet Actors, including crash recovery ([adapters/rivet](../adapters/rivet/README.md)). Two products now also claim to run unchanged Durable Objects code elsewhere: [clustered workerd](https://developers.cloudflare.com/changelog/post/2026-12-03-workerd-self-hosted-durable-objects/) and [OpenOrange](https://rivet.dev/changelog/2026-11-12-introducing-openorange/). Portability is therefore not a selling point on its own.
4. **Cost is fine when hot and bad when idle.** The flash-sale example costs about 25% more than one DO would if one DO could take the load. But an idle elastic object costs about **$4.75 a month** today, against roughly nothing for a sleeping DO, because the leader never stops ticking. That must be fixed before anyone is asked to adopt it.
5. **Recommended path:** ship a small npm library on Durable Objects focused on escrow and merges, use Cloudflare's replicas for reads once they are available, and use the measured results to open conversations with Rivet and Cloudflare.

## 1. The landscape

"Hot key" means one identity (one sale, one document) that gets more traffic than one instance can serve.

### Actors and durable objects

| System | Unit of state | How a hot key scales | Consistency | Where an elastic object fits |
|---|---|---|---|---|
| **Cloudflare Durable Objects** | Object with its own SQLite, [10 GB](https://developers.cloudflare.com/durable-objects/platform/limits/) | It does not. [About 1,000 requests/s](https://developers.cloudflare.com/durable-objects/platform/limits/) is a soft limit. Cloudflare's [guidance](https://developers.cloudflare.com/durable-objects/best-practices/architecture-guidance/) is to shard writes, build fan-out trees, or split by responsibility, by hand | One active instance; replies wait for durable writes | **Library on top**, today |
| ↳ DO read replication | Replicas of an object's storage | Reads only; `mode: "auto"`, writes go to the primary | Bookmarks exist in the API; the public guarantee is **unverified** | Replaces our `read` class |
| ↳ [Agents SDK](https://developers.cloudflare.com/agents/), [Containers](https://developers.cloudflare.com/containers/), [Workflows](https://developers.cloudflare.com/workflows/) | Built on or controlled from a DO, or one workflow run | Same as a DO; more instances, not a bigger one | Same as a DO | Doesn't change the hot-key problem |
| **[Rivet Actors](https://rivet.dev/docs/architecture/)** | Actor with its own SQLite | It does not; [shard by key](https://rivet.dev/docs/actors/design-patterns/) | One active instance; actions interleave at `await` | **Library on top** (works), or an engine feature |
| **[Akka SDK](https://doc.akka.io/concepts/multi-region.html)** | Event-sourced or key-value entity | Local reads in every configured region. The writer can move to the region that writes. Replicated writes with CRDTs are a separate option | Stale local reads; one primary, or eventual with CRDTs | **Closest prior art.** Missing: escrow, and copies that appear with demand (**unverified** that neither exists) |
| **[Orleans](https://learn.microsoft.com/dotnet/orleans/grains/stateless-worker-grains)** | Grain | Stateless workers multiply automatically. [Replicated grains](https://learn.microsoft.com/en-us/dotnet/orleans/grains/event-sourcing/replicated-instances) agree on one event order | Single activation by default | Library on top of replicated grains |
| **[Dapr actors](https://docs.dapr.io/developing-applications/building-blocks/actors/actors-features-concepts/)** | Actor with a pluggable store | It does not; the docs warn that one instance can be a bottleneck | One turn at a time | Library on top |
| **[Azure Durable Entities](https://learn.microsoft.com/azure/azure-functions/durable/durable-functions-entities)** | Entity | It does not; operations run one after another | Serial | Poor fit: queue-based calls lose the latency benefit |
| **[Golem](https://learn.golem.cloud/concepts/agents)** | WebAssembly actor | It does not; "use more actors" | One invocation at a time | Library on top; deterministic replay would suit copies |

### Durable execution

| System | Unit of state | How a hot key scales | Consistency | Where an elastic object fits |
|---|---|---|---|---|
| **[Restate](https://docs.restate.dev/foundations/services)** | Virtual Object per key | One writer per key, with concurrent shared readers | Journaled single writer | Closest API: `shared` and `exclusive` handlers. `merge` and `escrow` would be a **feature request** |
| **[Temporal](https://docs.temporal.io/workflow-execution/limits)** | Workflow run | It does not; history is capped at 51,200 events or 50 MB | Ordered history per run | Doesn't fit. Use it for checkout after the ticket is won |
| **Vercel** ([Fluid](https://vercel.com/docs/fluid-compute), [Workflows](https://vercel.com/docs/workflows), [Queues](https://vercel.com/docs/queues)) | No addressable object; function instances, runs, topics | Functions scale out; the state lives elsewhere | At-least-once delivery; runs replay events | Doesn't fit without an outside host such as Rivet |

### Databases, sync engines and infrastructure

| System | Unit of state | How a hot key scales | Consistency | Where an elastic object fits |
|---|---|---|---|---|
| **[Convex](https://docs.convex.dev/database/advanced/occ)** | Document | Conflicting writes retry; a [sharded counter](https://github.com/get-convex/sharded-counter) component spreads increments | Serializable | An escrow counter would make a good Convex component |
| **[PartyKit / PartyServer](https://github.com/cloudflare/partykit/blob/main/packages/partyserver/README.md)** | Room, which is a DO | It does not | Same as a DO | Library on top. [Hosted PartyKit closed on 23 October 2026](https://docs.partykit.io/how-partykit-works/); PartyServer continues on Cloudflare |
| **Fly.io** | Machine and volume | You route with [`fly-replay`](https://fly.io/docs/networking/dynamic-request-routing/). [LiteFS](https://fly.io/docs/litefs/) copies SQLite but is outside Fly's support | Whatever you build | A place to run a host, not a competitor |
| **[Electric](https://electric.ax/docs/sync/)** | A subset ("shape") of a Postgres table | Reads fan out over HTTP; it [does not handle writes](https://electric.ax/docs/sync/guides/writes) | Postgres decides | Complementary: elastic object for contended writes, Electric for display |
| **[Zero](https://zero.rocicorp.dev/docs/mutators)** | Rows cached on the client | Reads are local; writes run again on the server in a database transaction | Server wins, clients roll back | Same as Electric |
| **[LiveStore](https://docs.livestore.dev/overview/how-livestore-works/)** | Event log and local SQLite | Local; synced through a central backend | Eventual, one event history | Different problem: user-owned data |
| **[Jazz](https://jazz.tools/docs)** | Relational database inside your backend, with synced clients | **Unverified** | Transactions and mergeable text; hot-key behaviour **unverified** | Different problem |

**Correction to earlier notes.** `landscape.md` lists general-purpose DO read replicas as unverified. The API is in the workerd source and in the experimental type definitions (`configureReadReplication`, `primaryStub`, `routingMode: "primary-only"`), behind the experimental flag `replica_routing`. There is still no public launch or documentation that we could find.

## 2. Worker, Durable Object or elastic object?

```
Does the request need shared state?
  no  → Worker
  yes → Does one object keep up, with latency your users accept?
          yes → Durable Object. Stop here. (This is most applications.)
          no  → Can the state be split into independent keys?
                  yes → more Durable Objects
                  no  → What are most of the operations?
                          reads            → DO + read copies (KV, D1, or DO replicas when available)
                          mergeable writes → elastic object
                          claims on a limited quantity → elastic object (escrow)
                          ordered decisions → Durable Object. Nothing here helps.
```

An elastic object is justified only if **all** of these hold:

- **One identity is the problem.** It exceeds about 1,000 requests/s, or its users are far apart and need fast answers.
- **Ordered (exclusive) operations are a minority.** In our simulation, splitting by key won once they reached about 30% ([SYNTHESIS.md](../SYNTHESIS.md)). That figure is simulated.
- **The rest tolerates its class.** Reads may be a second stale. Merges must commute. Escrow may report "sold out" slightly early.
- **The state is small.** Copies receive the whole state in one message, so the ceiling is the host's message size: 16 MiB on Rivet, [32 MiB](https://developers.cloudflare.com/workers/runtime-apis/rpc/) on Cloudflare.

A numbered seat (seat A17) is not escrow. It needs one owner per seat, so split by seat or section.

### What people do today

| Escape hatch | Good for | What it costs you |
|---|---|---|
| **Shard by hand** (`sale:0` … `sale:15`) | Counters, ingest | You write routing, aggregation and rebalancing. One shard sells out while others still have stock. Changing the shard count needs a migration plan. Reading a total touches every shard |
| **KV for reads** | Rarely changing values | Changes can take [60 seconds or more](https://developers.cloudflare.com/kv/concepts/how-kv-works/) to appear elsewhere. $0.50 per million reads. "KV Instant" is in private beta |
| **[D1 read replicas](https://developers.cloudflare.com/d1/best-practices/read-replication/)** | Read-heavy relational data | You handle session bookmarks. Writes still go to one primary |
| **Queue in front** | Smoothing bursts | The buyer no longer gets an immediate answer. At least once, so you deduplicate. [5,000 messages/s per queue](https://developers.cloudflare.com/queues/platform/limits/) |
| **Waiting room** | Real ticket sales | Users wait. It is also the most honest answer to many flash sales |
| **Fan-out tree** | Broadcasting | Extra hop and routing logic; does nothing for writes |
| **Postgres or Redis** | Most inventory | One region's latency. Shopify runs [inventory reservations](https://shopify.engineering/scaling-inventory-reservations) on MySQL at large scale |

The library's value is mostly in the first row: it automates sharding for quantities, including rebalancing stock between shards and changing the shard count.

## 3. Paths to market, ranked

**1. npm library on Durable Objects.**
- *Who must say yes:* nobody. One developer with a hot object.
- *First milestone:* one real deployment on Cloudflare across three regions that beats a hand-sharded version at the same load, with cost measured on the bill. The idle cost is fixed first.
- *What kills it:* few people have the problem. Or a 200-line sharded counter is good enough for those who do.
- *Why first:* it is the only path that produces evidence without permission, and every other path needs that evidence.

**2. Native feature in Rivet's engine.**
- *Who must say yes:* Rivet's maintainers. The code is [Apache 2.0](https://github.com/rivet-dev/rivet), so a proposal can come with a working branch.
- *First milestone:* a design discussion backed by the adapter in this repo, asking for two things: leader moves as a native reschedule, and copies started from forks.
- *What kills it:* Rivet positions itself as [infrastructure for agents](https://rivet.dev/changelog/2026-10-26-introducing-rivet-3-0-preview/), not flash sales. And [multi-region is missing from Rivet 3](https://rivet.dev/docs/deploy/self-host/control-plane/multi-region/), which removes half the benefit for now.
- *Why second:* multi-region is still being designed, so there is a window to influence it. That is an inference from their docs, not something they told us.

**3. Pitch or RFC to Cloudflare.**
- *Who must say yes:* the Durable Objects product and storage teams.
- *First milestone:* a short post on the library's results, with narrow requests: per-method routing to replicas, a primary that can move, and a bounded counter that replicas can spend from.
- *What kills it:* they are already shipping the read half, and may consider a library enough for the rest.
- *Why third:* the largest payoff and the least control. The message is cheap to send, so send it as soon as path 1 has numbers. Do not wait on the reply.

**4. A standalone runtime.**
- *Who must say yes:* operators willing to run another stateful system.
- *First milestone:* a production user who cannot use Cloudflare or Rivet.
- *What kills it:* storage, fencing, placement and upgrades are years of work, and workerd clustering now gives away the base. Its [published design](https://workerd.dev/docs/guarantees/) (object-storage leases, epochs, output gates) is close to what we would build.

**5. A Blood-first platform with Anomaly.**
- *Who must say yes:* Anomaly. We found no public sign that they plan a hosting platform (**unverified**).
- *First milestone:* the merge and escrow rules checked by a Blood compiler, running as a Wasm kernel inside path 1.
- *What kills it:* it needs a new language, a new platform and a new primitive to succeed together. Blood is an early pre-alpha, and its compiler cannot infer that an operation commutes ([implementation.md](implementation.md)).
- *What to keep:* Blood as an optional way to write the kernel.

## 4. What it costs on Cloudflare

Paid-plan rates from [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), without the monthly included amounts or rounding:

| Meter | Rate |
|---|---|
| Requests, including each RPC between DOs and each alarm | $0.15 per million |
| Duration, billed as 128 MB per object | $12.50 per million GB-s, so **$0.0058 per object-hour** or **$4.15 per object-month** |
| SQLite rows written, including each `setAlarm` | $1.00 per million |
| Storage | $0.20 per GB-month |

A copy that stays busy adds about **$0.02 an hour** (20 gossip calls/s and its duration), or about $0.09 if the leader writes a row for every gossip round. Copies are cheap. Requests and rows dominate.

### Flash sale: 10 minutes at 10,000 requests/s

6 million requests: 80% read, 15% join, 5% buy. Durable, at most one row written per write op. These are calculations, not a bill.

| | One DO | Hand-sharded, 15 DOs | Elastic, 17 copies + leader + directory |
|---|---|---|---|
| Client requests to objects | $0.90 | $0.90 | $0.90 |
| Gossip and borrowing | – | <$0.01 | $0.03 |
| Topology lookups (assumes 500 active Worker isolates) | – | – | $0.23 |
| Duration | <$0.01 | $0.02 | $0.02 |
| Rows written | $1.20 | $1.20 | $1.40 |
| **Total for objects** | **$2.10** | **$2.12** | **$2.58** |
| Serves the load? | **No**, about a tenth of it | Yes, if stock is spread well | Yes, by the model; not tested at this rate |

- Workers in front add about $2 in all three cases.
- "17 copies" is 10,000 requests/s at 60% of a 1,000/s object.
- The hand-sharded column assumes the total stock is cached. If every read asked all 15 shards, those reads alone would cost $10.80. Serving them from KV would cost $2.40.
- Group commit should put rows well below this upper bound. We have not measured by how much.
- Whether Cloudflare bills requests that one overloaded DO rejects is **unverified**.

**A problem this exposed.** Every Worker isolate asks the directory for the topology up to five times a second (`topologyTtlMs: 200`). About 200 busy isolates would take the directory to 1,000 requests/s, the limit it exists to avoid. It needs a much longer cache, refreshed when a copy answers "retired", or the topology published through KV.

### A mostly idle object

| Per object per month | One DO | Elastic today | Elastic if it slept when idle |
|---|---|---|---|
| Duration | about $0 | $4.15 | about $0 |
| Keep-alive alarms, every 5 s | – | $0.60 | – |
| One request a minute | <$0.01 | $0.01 | <$0.01 |
| **Total** | **<$0.01** | **about $4.75** | **about $0.01** |

A DO that has finished its work and has no timers is [not billed for duration](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/). The leader sets a 50 ms timer when it starts and never clears it while it leads, so it never qualifies. For 100,000 mostly idle objects that is roughly $475,000 a month instead of storage costs. **An elastic object must become exactly one sleeping DO when it is cold.** This is the most important fix before any release.

Rivet Cloud charges [per node](https://rivet.dev/pricing/), not per active object, so idle ticking there costs memory rather than a metered fee.

## 5. Objections from a Cloudflare or Rivet engineer

| Objection | Answer |
|---|---|
| "Shard it. Our docs already say how." | Right for most cases, and for anything that splits cleanly. The library earns its place only when shards must share a limited quantity, or when the right shard count changes during the event. |
| "Read replicas are coming anyway." | Agreed. We would use them and delete our read path. |
| "Who actually has this problem?" | **No answer yet.** Ticketing, inventory, rate limits and usage quotas are plausible. We have no users and no interviews. |
| "Developers will mislabel a method as mergeable and corrupt data." | Partly answered. The API makes merges return a delta, and property tests catch many mistakes. Nothing proves commutativity, and Blood does not either. |
| "It breaks the mental model: one object, one thread, strong consistency." | True, and it should be opt-in for each class. Exclusive ops are ordered only relative to each other. An exclusive op that reads a merged count sees a stale one (REVIEW.md, finding 10). |
| "Your leader is still a bottleneck." | Yes. All gossip goes through it. Exclusive ops have the same ceiling as one DO, and we have not found the number of copies at which gossip alone saturates it. |
| "What if the leader's region is cut off?" | Copies keep serving reads, merges and their remaining shares. Exclusive ops and borrowing stop. There is no automatic failover to another region, because safe failover needs a quorum we do not have. |
| "Failover takes 20–30 seconds." | On Rivet with a 7 s threshold, yes; 45 s with the default. Copies can sell from their shares during that time. On hosted Cloudflare: **no answer yet**, not measured. |
| "Location hints are only hints." | Correct, and DOs do not move once placed. The core assumes a copy is where it asked for. It needs to measure instead. |
| "Your CPU numbers are simulated." | Correct. A virtual CPU stands in for the 1,000 requests/s limit. The policy needs a real load signal before production. |
| "Akka did this." | Largely, for reads and moving the writer. The differences we can defend are escrow as a method type, demand-driven copies, and running on serverless hosts. |
| "Why not in our engine?" | It would be better there: no forwarding, no router cache, faster copies. We need evidence of demand before asking. |

## Next steps

1. Let a cold object collapse to one sleeping DO, and cut topology lookups. Measure the idle cost at zero timers.
2. Deploy to Cloudflare in three regions. Compare one DO, a hand-sharded DO and the elastic version, with the actual bill.
3. Talk to five teams with a hot counter, quota or inventory key. If none would replace what they have, stop at the write-up.
4. Publish the results, then open the Rivet discussion and the Cloudflare request.
