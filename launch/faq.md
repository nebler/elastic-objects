# FAQ: the 15 hardest questions

Drafts for the owner. Facts are from [`claims.md`](claims.md). On Hacker News, answer in your own words: generated text is not allowed there.

**1. Isn't this just Akka?**
To a large part. Akka serves reads from regional replicas, can move an entity's primary to the region that writes, and offers replicated writes with CRDTs. It is a product, and this is a prototype. In its documentation we did not find a limited quantity split into shares, or copies that come and go with demand. If you are on the JVM, start with Akka.

**2. Isn't this just CRDTs plus a leader?**
Yes, plus shares of a limited number. A CRDT alone converges, but it does not stop two copies from each selling the last ticket. A bounded counter does, and that is a CRDT with escrow, published in 2015. The work here is in making the pieces survive lost messages, restarts, leader moves and deploys together. That is where the bugs were.

**3. Why not a database?**
Use one if you can. One row with a conditional update is simple and correct. Shopify runs stock reservations on MySQL, in production. A database is also the right tool if a rule spans several objects, or if you need queries. Shares are only interesting if one number gets too many writes for one place, or if a round trip to that place is too slow for each call.

**4. Why not Redis with a Lua script, or a sharded counter?**
A central Redis is exact, and far away for some callers. A fixed split is local, but one shard runs out while another has plenty. This prototype moves units between shards. We have not measured whether that is worth its complexity. That benchmark comes next, and "a fixed split is enough" is a possible result.

**5. Has it run in production?**
No. It has not run on deployed Durable Objects at all. It has run in a simulator, on local workerd and on a local Rivet engine.

**6. Then what are your numbers worth?**
The correctness results are about the real runtime code, under faults we inject. The latency and throughput numbers show shapes: capacity, distance and commit time are assumptions. Do not use them to plan anything.

**7. What happens when the leader's region dies?**
Copies go on serving reads and merges, and sell the shares they hold. Exclusive calls fail, and nobody can borrow more units. This lasts until the leader is back; there is no failover. Routers that start during the outage may not find the object, because its directory lives in the home region too. If the leader's storage is gone for good, so is the stock that it had not handed out.

**8. And when a copy dies with unsold tickets?**
They stay with it, because only its disk knows which ones it sold. Selling them again could sell one twice. By default, others get an error instead of "sold out" until it returns. With `escrow.leaseMs`, "sold out" can be said after a time, and those units stay off sale unless the copy comes back.

**9. Does it really never oversell?**
It did, in at least three ways, before the fixes. The current code passed 250 random simulated runs, 271,000 acknowledged calls. The same harness missed four of six faults that were planted later, and each of those has its own test. So we say "no duplicate in the runs shown". The contract promises it, and we would treat a violation as the most serious kind of bug.

**10. Did an AI write this?**
Yes. AI agents wrote the code, the tests, the reviews and the drafts of these texts, in about a day of commits. One person directed them. Builders and reviewers were different agents, but they share blind spots, and nobody outside the project has reviewed the runtime. That is a good reason for distrust. It is also why each round's findings are in the repository.

**11. Who needs this?**
We do not know. Confirmed users: zero. A search of public sources found many budgets that overshoot, but no case where one balance is spent in distant regions at once and a central counter or a fixed split would not do. Cloudflare's own sample suggests that about 99% of rate-limit counters are used from one data center. The case we want to test is a prepaid allowance that one customer spends from several regions.

**12. Can it cap my LLM bill?**
No. It can cap what you *authorize*, if every paid call asks first and your estimate is a real upper bound. A provider may go on generating after you stop reading. Reservations that expire, and budgets that refill, are also not built in. LiteLLM already reserves an estimate before each call; if you run one region, look at that.

**13. What if I put the wrong kind on a method?**
The types catch some mistakes: a merge cannot overwrite a value, and a plain exclusive cannot read a merged total as if it were exact. They do not catch a merge that *decides* from old data, such as "only if this user has not bought yet". `explore` tries pairs of calls on two separate copies and reports the shortest failure. It can miss some. When in doubt, use exclusive.

**14. What does it cost?**
We have no bill. By list prices, a busy sale costs somewhat more than one object would, if one object could serve it. An idle object should cost about as much as a sleeping Durable Object, because its timers stop. We have seen that in the simulator and in local workerd only.

**15. Cloudflare is building read replicas. Won't that make this pointless?**
It would make our read path pointless, and we would delete it. Replica routing is in the open-source workerd, behind an experimental flag; we found no public launch. We found nothing public about writes on replicas, or about shares of a quantity. If the platform ships those too, that is a better home for the idea than a library.

## Short answers to keep ready

- **Can I use it?** To experiment, yes. Not for data you want to keep. It is not on npm, and the stored format has no upgrade promise.
- **What is the licence?** [OWNER: decide. Two `package.json` files say MIT, but the repository has no licence file.]
- **What is Blood doing in there?** One small ticket kernel, compiled to WebAssembly, as an experiment. The runtime is TypeScript, and Blood does not check that methods merge.
- **"Third primitive"? Really?** It was the question we started with. Our bar is a second kind of workload and a second independent implementation. Neither exists.
