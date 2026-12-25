# The industry graveyard

What happened to 28 products and projects that sold a distributed-systems building block. The details, quotes and links are in [graveyard.jsonl](graveyard.jsonl). Researched on 25 December 2026.

**The short answer.** Most of these did not die of the cost of writing code. Money, owners, missing demand and unwanted trade-offs killed more of them. Agents help clearly in three of the 28, and none scored a 3. So this area gives weak support to the claim under test.

**The most important find.** Our idea has been offered before. In 2022 ElectricSQL described [split rights with a bounded counter](https://electric-sql.com/blog/2022/05/03/introducing-rich-crdts), using 1,000 concert tickets over ten nodes and moving shares toward demand. Its technical founder is an author of the bounded-counter research. The [2023 release notes](https://electric-sql.com/blog/2023/09/20/introducing-electricsql-v0.6) say that only a simpler repair technique worked. In 2024 the team [replaced the system](https://electric-sql.com/blog/2024/07/17/electric-next) with one that only sends reads out of Postgres. They blame complexity and do not say that escrow failed.

## Worth a second look

1. **celld: Durable Objects on your own machines.** One binary, one shared bucket, one owner per object and no consensus service. It had 6.4k stars when it was archived on 10 December 2026, because [its company joined Cloudflare](https://deno.com/blog/cloudflare). The idea did not fail.
   *Why now:* the [archived code](https://github.com/denoland/celld) is open source, and it runs the object model that we extend. *The risk:* Cloudflare promises the same in workerd, which could make a fork pointless.

2. **Project Darkstar: write for one thread, run on many machines.** Each event was a transaction that any machine could run. Oracle stopped the funding. The technical question was still open: [adding machines had lowered capacity](https://web.archive.org/web/2020/https://queue.acm.org/detail.cfm?id=1483105), and one user slowed a whole game by writing a single object in every task.
   *Why now:* a person had to find and split that object. An agent can do it from a conflict trace and test the result. *What stays:* real conflicts between machines still cost a network trip.

3. **FoundationDB's layers: a small trusted core with custom code above it.** Few ready-made layers appeared, though [Snowflake wrote four for itself](https://news.ycombinator.com/item?id=16877395).
   *Why now:* a layer is a small job with a clear contract, and a simulator can test it. *What stays:* tuning, schema changes and running the cluster.

4. **Bigset: Riak's repair for mergeable sets.** Riak rewrote the whole set on every insert, so writes slowed as sets grew. [Sending only the changes did not help](https://arxiv.org/pdf/1605.06424), because the store still rewrote one value. Giving each element its own key did help. The company collapsed a year later.
   *Why now:* no limit moved. We probably have the same defect, since our state is copied whole.

5. **Mesos: a scheduler for each application.** One commenter in the retirement discussion says that [writing a framework was too much work](https://news.ycombinator.com/item?id=26713082) for the benefit.
   *Why now:* an agent can write and tune a small policy. *What stays:* each scheduler saw only part of the cluster, which was a design flaw.

## Why things ended

| Main cause | Examples | Do agents change it? |
|---|---|---|
| Money, or an owner with other plans | RethinkDB, Fauna, Parse, Realm sync, LiteFS Cloud, Basho, celld | No |
| Few users wanted the trade-off | Deno's many regions, Turso's edge copies | No |
| An early promise set a ceiling | SimpleDB, App Engine entity groups, Meteor's live queries | Little. The successors removed the limit |
| Too much for the developer to do or grasp | Mesos, Darkstar, Terracotta's shared objects, Amazon SWF, ElectricSQL | Partly |
| Too few ways in or out | Service Fabric Mesh, Jini, Manta's jobs | A little: porting is cheaper |
| A new language | Dark, Eve | Mixed |

**Sound ideas that died for other reasons:** celld, pushed query results in RethinkDB, hosted backends like Parse, and bigset. Pushed results and hosted backends have since become common, so only celld and bigset are still open.

**Global placement had little demand.** Turso reports that [70% of its users never made a copy in another region](https://turso.tech/blog/upcoming-changes-to-the-turso-platform-and-roadmap). Deno went [from 35 regions to 6](https://deno.com/blog/greatly-exaggerated): most applications used a database in one region, and a warm distant region often beat a cold near one. These are the companies' own statements about their own users.

**Better guarantees did not sell by themselves.** RethinkDB's founder says users wanted [timely arrival, speed on their own quick tests, and a use case](https://web.archive.org/web/2017/http://www.defmacro.org/2017/01/18/why-rethinkdb-failed.html).

**Agents also kill products.** Dark's founder says coding agents made its special editor [the wrong product](https://blog.darklang.com/goodbye-dark-inc-welcome-darklang-inc/). Agents favour ordinary languages and files.

**Not everything here is dead.** SWF, Orleans, Akka and GigaSpaces are still offered.

## What this project should do next

1. **Add two controls to the workload atlas.** The first is one object that moves to its callers and never splits. Cloudflare has described that feature [since 2020](https://news.ycombinator.com/item?id=24616169), and its documentation [still lists it as planned](https://developers.cloudflare.com/durable-objects/reference/data-location/). The second is regional read copies of one ordinary object, which is the part ElectricSQL kept. Only wins that survive both controls belong to merge and escrow. If none survive, stop building them.
2. **Measure state size.** Insert one row into an `each` or `log` field that holds 1,000, 10,000 and 100,000 rows. Record bytes written and the time to start a copy. If they grow with size, store each row under its own key.
3. **Prototype the splitting loop.** Record which field makes calls wait. Give the trace to an agent and let it reclassify or split that field. Accept the change only if the checker passes and the same load runs faster.
4. **Try the last celld release as a second host.** Run two local nodes and the existing crash tests. Stop if workerd ships first.
5. **Make the simulator less kind to small regions.** Add cold starts and limited capacity, then check whether a nearby copy still wins in a burst.
6. **Read closely:** the bigset paper, Waldo's 2008 article, and the archived [Cloudstate protocol](https://github.com/cloudstateio/cloudstate), an earlier attempt to declare how state behaves.

## What I could not verify

- **Causes that nobody published.** I found no founders' account of why Cloudstate and Kalix, Manta's jobs, Realm sync, Eve or Reflect did not succeed. Parse has only outside opinion.
- **ElectricSQL's reservations.** The documentation says that they were still to come. I did not find a statement that they were cancelled, or why.
- **Adoption numbers.** I found none for Durable Entities, Dapr actors, Orleans outside Microsoft, or Akka before and after its licence change.
- **Darkstar after 2008.** I found no later measurement that shows whether adding machines ever helped.
- **Weak evidence.** The Mesos, FoundationDB and Fauna user views come from Hacker News comments. I could not check who wrote them.
- **Not covered.** I found too little on Macrometa's current state, Fastly, Lambda@Edge, Coherence, Couchbase Mobile, failed Temporal competitors, State Backed, Convex and Erlang outside telecom. I left out Skiff, Docker Swarm, CoreOS fleet and Hazelcast, because they added little.
- **How sources are marked.** In the data file, `abstract` also covers long pages where I read only the relevant part. Forum comments are marked `secondary`. Some launch years and founder names come from general knowledge.
