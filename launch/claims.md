# Claims ledger

Draft for the owner. Every factual claim in `launch/` about this project should be a row here. If a row changes, change the text that uses it.

**Labels**

- **measured**: wall-clock time or real counts on one laptop. Where capacity or distance was injected, the row says so.
- **simulated**: the runtime's own code on a virtual clock.
- **modelled**: a cost model or arithmetic, not the runtime.
- **designed**: true by construction of the code, with a test where named.
- **record**: a count of what a document in the repository says.
- **cited**: somebody else's statement, with a link. Not checked by us.

All results are from 2026-12-24 and 25. "Older build" means that the runtime changed after the result. The numbers should be made again on the release commit.

## Claims we can make

### What it is

| # | Claim | Label | Backed by | Say with it |
|---|---|---|---|---|
| C1 | One object in the code runs as several copies plus one leader; methods are read, merge or exclusive | designed | `runtime/README.md`, Concepts; `runtime/test/sim.test.ts` | – |
| C2 | A copy sells from its own share without asking another machine, and waits only if units are missing | designed, simulated | `runtime/test/contract.sim.test.ts`, "a merge waits for nobody, a take waits only if units are missing" | A keyed call without `first: true` goes to the leader |
| C3 | Units taken never exceed units put, and no serial is given out twice, is a tested promise | simulated | `runtime/CONTRACT.md` [units]; `runtime/test/v2.sim.test.ts` | "Promise with a test", not "proof". It was false in earlier builds (C10–C12) |
| C4 | Exclusive calls take effect in one order, also while the leader moves | simulated, measured on local workerd | `runtime/CONTRACT.md` [order]; `sim.test.ts`; `workers.test.ts` | Only among exclusive calls. They see merges late, unless declared `sees: "acknowledged"` |
| C5 | An acknowledged call survives a restart of any node | simulated, measured on local workerd | `crash.sim.test.ts`; `workers.test.ts` | Assumes that the object's storage survives. Not failover |
| C6 | Some mistakes do not compile: `value()` on a merged field in a plain exclusive, `set` in a merge, an `async` method | designed | `runtime/test/types.ts` (40 cases) | A merge that decides from a `peek()` still compiles |
| C7 | Every sentence of the contract names a test, and a test checks that those tests exist | designed | `runtime/test/contract.sim.test.ts` | Round 3 lists five sentences whose test does not really show them |

### What broke

| # | Claim | Label | Backed by | Say with it |
|---|---|---|---|---|
| C10 | A lost gossip reply sold tickets twice: 24 duplicates on seed 1 with 20% of such replies dropped | simulated | `REVIEW.md` finding 1; `review.sim.test.ts`, "never oversells when gossip replies are lost ..." | Fixed |
| C11 | A repeated, late gossip message sold 82 units twice in 10 runs, with 10% of gossip repeated up to 2 s late | simulated | `experiments/limits/BUGS.md` B9 | Fixed |
| C12 | Adding −5 and then +5 tickets sold five tickets twice: 25 sales, 20 distinct | simulated | `reviews/api-and-primitive.md` finding 1 | Fixed: bad amounts are refused |
| C13 | One study and six reviews, and each found defects | record | `REVIEW.md`, `BUGS.md`, `reviews/*.md`; collected in `site/src/data/reviews.ts` | Do not add the rounds up: 91 graded entries, some counted by two reviewers, some gaps and not bugs |
| C14 | A fix brought a critical bug: a node that failed to recover several times could forget acknowledged calls | simulated | `reviews/round1.md` finding 1 | Fixed |
| C15 | The last round found one more high defect, a report counted twice after a compaction | simulated | `reviews/round3.md` finding 1 | Fixed |
| C16 | Final code: 250 random runs, 1,250 object lives, 271,000 acknowledged calls, no broken promise | simulated | `reviews/round3.md` §5 | Always next to C17 |
| C17 | With six mechanisms broken on purpose, that harness noticed two | record | `reviews/round3.md` §5 | Each of the other four has a test of its own |
| C18 | AI agents wrote the code, the tests and the reviews; no outside person has reviewed the runtime | record | `site/src/content/docs/12-reviews.mdx` | Remove the second half once it is false |

### Numbers

| # | Claim | Label | Backed by | Say with it |
|---|---|---|---|---|
| C20 | Demo at 800 requests/s: the single object answered 193/s and refused 75%, the elastic one answered 796/s and refused none. No duplicates on either side | measured on local workerd, **with modelled capacity (200/s per object) and injected distance** | `demo/RESULTS.md` | One run per row, in memory, older build. It shows that copies share work correctly, and is not a speedup |
| C21 | Recorded showcase: 3,000 of 3,000 sold against 675; the elastic side refused 52 requests | measured, same conditions, capacity 50/s per object | `SHOWCASE.md` | Never without "modelled". Older build |
| C22 | The ceiling is about 1,100 ÷ *x* operations/s, where *x* is the exclusive share. At 100% exclusive it is that of one object | simulated at 1 ms per call | `experiments/limits/RESULTS.md` §1 | Older build; assumed cost |
| C23 | Splitting by key wins once the exclusive share is larger than the hottest shard's share of traffic | simulated; same shape measured on the Rust prototype | the same, §1 | Replaces the old "30%" rule in `SYNTHESIS.md` and `research/positioning.md` |
| C24 | With plenty of stock a purchase takes 5.7 ms at the median, against 94 ms at a leader. In the last 1% it takes 132 ms against 90 ms | simulated | the same, §2 | Older build. Quote both halves |
| C25 | In the last 1%, 27% of "sold out" answers were too early | simulated | the same, §2 | Older build; later fixes changed this path, and it was not measured again |
| C26 | With the leader's region cut off for 20 s, reads and merges went on in all regions. Exclusive calls from elsewhere failed | simulated | the same, §4 | New routers also need the directory once, in the home region |
| C27 | On local Rivet Actors: killed and frozen processes, 6 runs, no acknowledged sale lost and none repeated. The leader came back after 18 to 31 s | measured, one machine | `adapters/rivet/README.md` | With a 7 s failure threshold. 45 s with the default (one run) |
| C28 | A simulated fleet of 500 agents or fewer is served well enough by one plain object; the crossover was between 1,000 and 2,000 | simulated, scripted agents | `examples/agent-swarm/README.md` | It is an argument against us. Keep it |
| C29 | Turning durability on lowers saturated local throughput by a factor of 4 to 6 | measured on local workerd, noisy | `runtime/README.md`, Cost of durability | Older build |
| C30 | An idle object holds no timer and no alarm | simulated, measured on local workerd | `round2.sim.test.ts`; `workers.test.ts` | Never seen on a bill |

| C31 | The object in the long post sold 100 different tickets to 150 buyers from five regions, and `left` from eu then said 86 | simulated, seed 1, 2026-12-25 | The post's code run with `simulate(TicketSale, { seed: 1 })`; the same shape as `runtime/examples/quick-start` | Run again if the snippet or the runtime changes |

### Others

| # | Claim | Label | Backed by |
|---|---|---|---|
| C40 | A Durable Object has a soft limit of 1,000 requests/s | cited | [Cloudflare](https://developers.cloudflare.com/durable-objects/platform/limits/) (read 2026-12-25) |
| C41 | Akka serves reads from regional replicas, can move an entity's primary to the region that writes, and offers replicated writes with CRDTs | cited | [Akka](https://doc.akka.io/concepts/multi-region.html) (read 2026-12-25) |
| C42 | Rights to a bounded number, split over replicas, were published on top of Riak in 2015 | cited | [Balegas et al.](https://arxiv.org/abs/1503.09052) |
| C43 | MRVs split one numeric value over database records and rebalance them | cited | [Faria and Pereira](https://github.com/nuno-faria/mrv) |
| C44 | Shopify reserves stock from a pool of unit rows in MySQL | cited | [Shopify](https://shopify.engineering/scaling-inventory-reservations), as read for `research/landscape.md` |
| C45 | ThrottleKit claims leases with an exact global limit, also across regions, checked in TLA+ | cited, not verified | [README](https://github.com/AmeyaBorkar/throttlekit) (read 2026-12-25) |
| C46 | About 99% of Cloudflare's rate-limit keys were incremented in one data center, in its sampled traffic | cited | [Cloudflare](https://blog.cloudflare.com/global-rate-limiting/), as read for `research/bolder-paths.md` |
| C47 | We did not find a shipped general actor API that combines the four behaviours on one identity | record of a review | `research/landscape.md`. "We did not find", never "there is none" |
| C48 | LiteLLM reserves a request's estimated cost before the call. A per-session budget was still passed by concurrent calls in an open issue | cited | [docs](https://docs.litellm.ai/docs/proxy/budget_reservation.md), [issue 34732](https://github.com/BerriAI/litellm/issues/34732) (read 2026-12-25) |
| C50 | A search of public sources found 56 observations of budget, limit, hot-object and inventory trouble, and no public case of one binding balance spent in distant regions at once where a central hold or a fixed split fails | record of a review | `plan/demand.md` |
| C49 | LiteLLM's guide for several regions: "A Redis-backed allowance of 100 RPM in each of two regions can permit 200 RPM across them" | cited | [docs](https://docs.litellm.ai/docs/proxy/multi_region) (read 2026-12-25) |

**Quote to drop.** `research/bolder-paths.md` quotes the same guide as "Most deployments accept per-region enforcement", and site chapter 19 repeats the point. I did not find that sentence on the live page on 2026-12-25, and `plan/demand.md` could not find it in the source either.

## Claims we must NOT make yet

| # | Do not say | Because | What would allow it |
|---|---|---|---|
| F1 | It runs on Cloudflare, across regions, at any latency or cost | It never has | A deployed run with raw data and the bill |
| F2 | "N times faster" or "scales N×" | Capacity in the demo is a parameter. N copies give N parameters | A deployed run with no modelled CPU |
| F3 | "Never oversells", "proven", "correct" | It was false three ways. The harness misses planted faults | Never as a slogan. "No duplicate in the runs shown" is fine |
| F4 | "Exactly once" | Keys are forgotten after a time, and side effects are outside | Say "a repeated key runs at most once while the key is kept" |
| F5 | Highly available, fault tolerant, survives a region | No failover. One dead copy can block "sold out", exact methods and some retries | Failover, with fault tests on real hosts |
| F6 | "A third primitive" as a fact | Our own bar is not met | A second workload and a second implementation |
| F7 | New, first, only, novel | Akka, Anna, bounded counters, MRV, ThrottleKit | Only C47, in those words |
| F8 | "Your LLM budget can't be overspent" | We bound what is authorized. Holds and refills are not in the runtime. Estimates can be wrong, and providers can go on generating | Even with a gateway integration: "authorized spending stays within the allowance, if ..." |
| F9 | Better than Redis, LiteLLM, ThrottleKit, Akka or a fixed split | Never compared | A benchmark that names the losses too |
| F10 | Users, demand, "teams are asking" | Zero confirmed | Names, with permission |
| F11 | Cheaper, or "costs nothing when idle" | List-price arithmetic. No bill | A bill |
| F12 | "The compiler checks that your merges commute", or that Blood does | Neither does. The types stop some mistakes; `explore` searches for others | – |
| F13 | Bounded staleness | A read reports a bound; nothing keeps it small | – |
| F14 | "We found every bug", or a total such as "91 bugs" | Each round found something. Entries overlap | "The findings of each round are listed" |
| F15 | Reviewed independently | The reviewers were agents of the same project | An outside reviewer who agrees to be named |
| F16 | Backed by or built with Cloudflare, Rivet, Anomaly or any researcher | None of them has been asked | Their written consent |
| F17 | Portable to any host | Two hosts, both local, sharing one core | – |

## Published text that breaks these rules today

| Where | Text | Rule |
|---|---|---|
| `README.md`, code comment | "no round trip, never oversold" | F3; and the example passes `{ key }` without `first`, so that call *does* make round trips |
| `README.md`, Blood paragraph | "let the compiler check how each method touches state" | F12. The runtime is TypeScript, and its elastic Blood syntax is commented out |
| `README.md`, first line, and the GitHub description | "third serverless primitive" | F6. The README at least says "proposed" |
| `README.md` | "the platform copies it across machines and regions on its own" | F1 |
| `SYNTHESIS.md` | "bounded staleness"; "Splitting by key beats elastic once exclusive ops reach about 30%" | F13; C23 corrected this |
| `experiments/limits/RESULTS.md` | "no refund", "one pool per object", idle objects cost $4.74 | True of the build it tested, no longer true. It needs a note at the top |
