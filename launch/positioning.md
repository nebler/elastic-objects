# Positioning

Draft for the owner. Nothing here has been published. Claim numbers such as C7 refer to [`claims.md`](claims.md).

## Which of the three things are we launching?

| Lead | For it | Against it | Verdict |
|---|---|---|---|
| **The primitive**: "a third primitive beside Workers and Durable Objects" | It is the original idea, and the easiest to say | It invites a comparison with Akka that it loses on maturity. Our own landscape review says the broad novelty claim fails. It has never run on the platform it wants to extend. Our own bar for the phrase is a second workload and a second independent implementation; we have neither | Use it as background. Ask it as a question, at the end |
| **The product**: "a budget that can't be overspent" | It names a user and a cost | Confirmed users: zero. Holds, refills and expiry are not in the runtime. A bill is only bounded if every paid call goes through the gateway and every estimate is a true upper bound. LiteLLM already reserves before the call, and ThrottleKit already claims leases with an exact limit | Not a lead until an operator's trace has been replayed against the simple designs |
| **The method**: how the thing was attacked, and what broke | It is the only claim that is fully backed today. The findings, seeds and failing tests are in the repository. It is useful to a reader who never uses our code | Told as "look what AI agents did" it is dull, and it draws the wrong argument | **Lead with this, but lead with the bugs and not with the agents** |

### The recommendation

Lead with the bug record of one concrete protocol: **three ways our simulator sold the same ticket twice.**

1. **It cannot be caught overclaiming.** The subject of the post is where the claim "never oversells" was false. A reader who finds a fourth way improves the story.
2. **It answers "we've seen this" before it is said.** The first paragraph can admit that shares of a bounded number are decades old. What is new to most readers is where such a design breaks: a lost reply, a repeated message, a negative number. Anyone who hands out leases, quota slices or stock has the same three traps.
3. **It selects the right people.** Someone who reads 2,000 words about a lost reply is a person who can review the protocol. That is what the project needs next.

The other two support it:

- **The primitive** is the setting. The reader needs the three kinds of method and the quantity to follow the bugs. That takes 400 words, and the reader has then learned the primitive without being sold it.
- **The product** is the ending: "the next test is somebody's real allowance, against a fixed split and a central counter". It is a request for a trace, and not an offer.

**When to change the lead.** If a real deployment and a fair benchmark show a win for one operator, lead with that operator's problem instead. If a fixed split ties, publish that; it is a good second post.

## One sentence

> Elastic Objects is a research prototype in which one stateful object runs as several copies, each selling from its own share of a limited quantity; it has never been deployed, and the repository lists the bugs its reviews found.

Under 100 characters: **One stateful object, several copies, one limited stock. A prototype, with its bug record.**

## One paragraph

> A Durable Object is easy to reason about because there is one of it, and that is also its limit. Elastic Objects is a prototype runtime that keeps one object in the code and runs several copies of it. You declare the state as typed fields and mark each method as a read, a merge or an exclusive. Reads and merges run on a nearby copy; exclusives run on one leader. A limited quantity, such as tickets or credits, is split into shares, so a copy can sell from its share without asking anyone. The ingredients are old: escrow, CRDTs, a movable primary as in Akka. In simulation, the final code kept its promises through 250 random runs with crashes and lost messages. Before that, seven rounds of study and review each found defects, and we published them. It has not run on deployed Durable Objects, it has no failover, and nobody uses it.

## One page

**The problem.** Some state belongs to one identity: a concert, a customer's credit. If that identity gets more traffic than one single-threaded object can serve, or its users sit on several continents, you split it by hand. For independent items that is easy. For one limited number it is not: one shard sells out while another still has stock.

**What we built.** A TypeScript runtime for Cloudflare's Durable Objects, plus a deterministic simulator of it. The author picks typed fields and one of three kinds of method:

| Kind | Runs on | Example |
|---|---|---|
| read | a nearby copy; may be behind | tickets left |
| merge | a nearby copy; only writes that commute | join the queue, buy from this copy's share |
| exclusive | the one leader, one at a time | claim a name, add stock |

**What is old.** Almost all of it. Escrow transactions and bounded counters split a limit into rights. CRDTs and Anna merge writes. CALM says which programs need no coordination. Akka routes reads to replicas by return type and can move an entity's primary to the caller's region.

**What may be new.** We did not find a shipped, general actor API that puts regional reads, mergeable writes, a movable exclusive writer and copies that come and go with demand on *one* identity. That is the result of a literature review, not proof. It also only matters if somebody needs the combination.

**What we know.** In simulation, the final code kept its safety promises in 250 random runs. On two local hosts it sold correctly, also after killed processes. Each number of ours is simulated, or measured on one laptop with modelled capacity and distance.

**What we do not know.** Latency, cost and behaviour on deployed objects. Whether it beats a fixed split, a central counter or a lease library. Whether authors classify methods correctly. Whether anyone needs it.

**Where it is the wrong tool.** Most applications. If one object keeps up, use one. If the state splits into independent keys, split it. If most operations need strict order, copies do not help. If a rule spans objects, use a database.

**Who should look at it.** People who hand out leases, quota slices or stock across machines, and people who like breaking such protocols.

**What we ask.** Break it: a seed, a sequence of calls, or an argument. And if you run one allowance in several regions, tell us what you do today.

## Words

| Say | Do not say | Why |
|---|---|---|
| "in simulation", "on one laptop" | "proven", "battle-tested", "guaranteed" | 250 clean seeds are evidence, and the harness missed four of six planted faults |
| "sells from its share" | "zero latency", "coordination-free" | Shares are borrowed from a leader |
| "did not oversell in the runs shown" | "never oversells" | It did, three ways, before fixes |
| "authorized spending" | "your bill" | We do not see the provider's bill |
| "a prototype runtime" | "platform", "production-ready" | It has not been deployed |
| "we did not find" | "the first", "the only" | A review cannot show absence |
| "copies start when the runtime sees demand" | "infinite scale", "autoscaling" | The exclusive share caps it, and spawning was only tested locally |
| "one leader; no failover" | "highly available" | Both halves in the same breath |
