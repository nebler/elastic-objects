# The closest relatives: why are they not in use?

Written 25 December 2026 from papers, issue threads, documentation and source files. I ran no code. Text in "double quotes" is copied from the linked source. **Authors**, **users** and **I infer** mark who is speaking. "This project" means elastic objects: `read`, `merge` and `exclusive` methods, plus `quantity`, a fixed amount split into shares (escrow).

## The one-page answer

**Verdict.** As a general product (one hot object that copies itself across regions), the evidence points to a known dead end. The mechanism works. It has worked several times. What is missing, each time, is people who need it. Two narrower parts are still alive: the contract for repeated calls, and the checking method. Neither needs copies or escrow.

**The strongest argument that this repeats a dead end**

1. *The parts already exist.* Akka sells one entity with local reads in every region, a primary that [moves to the region where writes arrive](https://doc.akka.io/operations/regions/setup.html), and merging writes. Handlers are marked read-only or not, and the mark decides the routing. Two of this project's three simulated wins come only from [a leader that moves](../plan/atlas.md). Akka does that by default.
2. *The platform is building another part.* Cloudflare's open source runtime holds an [experimental read-replica API for Durable Objects](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/actor-state.h).
3. *The automatic part is old.* Orca chose between one copy and many from observed use, and moved the single copy to its heaviest user, [in the 1990s](https://www.cs.cornell.edu/raoul/papers/tocs98.pdf).
4. *The people best placed to continue did not.* Orleans' maintainers made automatic global placement an explicit [non-goal](https://github.com/dotnet/orleans/issues/7485#issuecomment-1012564196). ElectricSQL described escrow, left its general service as a TODO, and moved to read-only sync.
5. *Users asked for something else.* In the Orleans threads I read they want failover between regions, data that stays in a region, and calls between clusters. Those with hot actors wanted read copies inside one cluster.
6. *What is left is escrow, and it is weak when it matters.* The Lucy paper measured that 1% of decrements halves throughput. This project's [simulation](../plan/tails.md) says the same in another way: near sell-out a take costs about what a central check costs.

**The strongest argument that something has changed**

1. *Hosting.* Orleans and Orca had to supply the servers and the runtime. Here a platform runs both. This is my inference. It makes trying cheaper. It does not create demand.
2. *Checking is cheaper.* Microsoft's CCF team tied its second model to real runs in about [one engineer-week](https://arxiv.org/pdf/2406.17455). MongoDB had expected every further model to cost nearly as much as the first.
3. *Agents are a new kind of caller.* They repeat calls whose answer was lost. In [one 2026 preprint](https://arxiv.org/pdf/2609.29095), keys on every write cut duplicates from 28% to 4%, and for calls that take effect late the tool's contract mattered more than the model.

These are real changes, but they do not rescue the main idea. The third supports a keyed call to one ordinary object. **I found no source that shows new demand for hot objects written from many regions.**

**What would change my mind.** (a) The atlas still shows wins against one object that moves and against plain regional read copies. (b) Someone names a workload that has many regions, one hot bounded amount, and long periods of plenty. Without both, stop extending copies and escrow. Keep the keyed-call contract and the test method.

## 1. Geo-distributed Orleans (2017, removed 2020)

**What it did.** One actor could have an instance in each datacentre. Each call chose a fast local version or the confirmed one. *Same as here:* stale local reads, strong calls through one place, a choice per call. *Different:* every update ends in one total order, so a local write is only tentative. There is no merging class and no escrow. The leader is fixed ("a simple statically-determined leader") or is external storage. The developer sets the mode by hand. The paper names this project as future work: "one could develop adaptive protocols that switch between configurations automatically." ([paper, archived copy](https://web.archive.org/web/2020id_/https://www.microsoft.com/en-us/research/wp-content/uploads/2017/10/Geo-Orleans-OOPSLA17.pdf))

Its shop test let calls be local "without risking to oversell items, i.e. everywhere except in confirm(cart-id)". So each sale went to one place. A `quantity` would make that step local while stock lasts.

**Why it is not in use**
- *Authors:* "we had to remove support for multi-cluster functionality. We intend to bring it back as a grain directory plugin at a later time." ([3.2.0, June 2020](https://github.com/dotnet/orleans/releases/tag/v3.2.0)). The [issue for its return](https://github.com/dotnet/orleans/issues/7485) has been open since January 2022. Its non-goals: "We want to avoid any notion that this is some kind of panacea for globe-spanning applications which automatically do the most optimal thing in any given situation."
- *It also had a fault.* A user reported in 2018 that "this deployment doesn't withstand a region shutdown." An author of the paper reproduced it and wrote: "I don't think this has been thought through very well, and a fix will likely require some work." Only the single-instance mode was affected. It was closed because the feature was gone ([#5153](https://github.com/dotnet/orleans/issues/5153)).
- *Users:* on removal, one comment: "This broke my project." ([#6498](https://github.com/dotnet/orleans/pull/6498)). Later requests are about regions as failure zones, for example [two Azure regions, one cluster](https://github.com/dotnet/orleans/issues/7430). A maintainer answered there: "I generally recommend keeping clusters in each region separate". Hot actors do come up, but inside one cluster and for reads: [#1490](https://github.com/dotnet/orleans/issues/1490), [#5725](https://github.com/dotnet/orleans/issues/5725), [#447](https://github.com/dotnet/orleans/issues/447). The answers were caches and stateless workers.
- *I infer:* a small user base made a hard feature easy to drop. The team did not say this.

**Today.** Orleans is maintained. Event-sourced grains survive, and [their page](https://learn.microsoft.com/en-us/dotnet/orleans/grains/event-sourcing/) still mentions geo-replication, which looks out of date.

**Numbers (measured, Azure, California and Netherlands).** Repeated local calls "below 3ms"; strong calls from the far side about 147–155 ms. This project: median about 5 ms against 105 ms (simulated latency). The gain is the same and was shown on real machines nine years ago. Also: "multiinstance exhibits lower throughput than single-instance" when servers are busy, and "Since a well-tuned system avoids hot-spots, it is not a typical workload."

**Do.** *Copy* the shop test, with stock as a `quantity`. *Test* the loss of a whole region, as in #5153. *Stop* presenting local latency as a new result.

**Ask** the paper's authors: who was the "early adopter", did they use copies, and what broke? Ask Reuben Bond (Microsoft, works on Orleans): what did the partner team need? I could not open the present-day pages of Burckhardt and Bernstein.

## 2. ElectricSQL: Rich-CRDTs and reservations (2022–2024)

**What it did.** The [2022 post](https://electric-sql.com/blog/2022/05/03/introducing-rich-crdts) describes this project's `quantity`: "You give each of 10 nodes an allocation of 100 ticket reservations." It would "proactively allocate and re-balance the reservations so they are held by the nodes/clusters that require them." It also advises: "use reservations sparingly where necessary".

**Built or only described?** Partly built. The first codebase, [Vaxine](https://github.com/electric-sql/vaxine), contains a bounded counter that moves rights between datacentres ([source](https://github.com/electric-sql/vaxine/blob/main/apps/antidote/src/bcounter_mgr.erl)). It appears to be inherited from the research database AntidoteDB. The general reservations service is a [short design note](https://github.com/electric-sql/vaxine/blob/main/docs/design/reservations.md) that ends in a TODO. By 2023 the product's "invariant support is limited to referential integrity using compensations" ([v0.6](https://electric-sql.com/blog/2023/09/20/introducing-electricsql-v0.6)).

**Why it is not in use**
- *Authors*, on [the 2024 rewrite](https://electric-sql.com/blog/2024/07/17/electric-next): "Coming from a research background, we wanted the system to be optimal. As a result, we often picked the more complex solution from the design space". And: "The complexity of the stack has provided a wide surface for bugs". They chose to "start with read-path only". **The post never mentions reservations or escrow.** It does not say that they failed.
- *Users:* only through the authors, who say early adopters "reported performance and reliability issues". I found no user asking for reservations.
- *I infer:* escrow was never tested by the market. The system around it was too large.

**Numbers.** None for reservations.

**Do.** *Copy* their order: ship the smallest useful part first. *Stop* citing them as proof that escrow was tried and dropped. *Test* whether one user needs a share held offline or in a region.

**Ask** Valter Balegas (co-founder) and James Arthur (now lists Neon on GitHub): did any customer ask for reservations, and why did the service stay a TODO?

## 3. Orca (about 1988–2000)

**What it did.** Programs shared objects with declared operations. The compiler sorted them into reads and writes. The runtime either copied an object to all machines or kept one copy, by comparing the expected messages of both. It used compile-time guesses, then counts that age, with a margin against flapping. A single copy moved to the machine that used it most. ([1998 paper](https://www.cs.cornell.edu/raoul/papers/tocs98.pdf); I read most of it, not all.) *Same as here:* copies chosen from use; the single copy moves to demand. *Different:* a local cluster, no stale reads, no merge class, no escrow, all writes in one order, all copies or none.

**Why it is not in use**
- *Authors* name one cost: "The disadvantage of using a new language is that it is hard to reuse existing code". On wide-area links, good speed came only "if the programs are optimized to take the multilevel network structure into account" ([1997 report](https://liacs.leidenuniv.nl/~plaata1/papers/tr430.pdf), read in part).
- *Users:* I found none outside research. I found no statement on why it ended.
- *I infer:* it solved parallel computing on clusters, a field that moved on. The placement rule itself was not what failed.

**Numbers (measured, 32 machines, one cluster).** Most programs came within 1% of hand-made placement. The worst was 8.7% off. In one program, compile-time guesses alone took 511.88 s and run-time counts 14.43 s. A write to 32 copies took 84.7 µs. This project's round trips of around 100 ms are about a thousand times longer, so a wrong choice costs far more here.

**Do.** *Copy* the rule, as a rival policy in the atlas, and the measure: distance from the best manual placement. *Stop* claiming the automatic choice as new.

**Ask** Henri Bal, or Frans Kaashoek (professor at MIT): did automatic placement ever pay off on wide-area links without rewriting the program?

## 4. Tools that work out the classification

| | [Hamsaz](https://mohsenlesani.github.io/companion/popl19/POPL19.pdf) (2019) | [Katara](https://arxiv.org/pdf/2205.12425) (2022) | [Lucy](https://www.vldb.org/pvldb/vol12/p14-whittaker.pdf) (2018) |
|---|---|---|---|
| User writes | State, rules and methods in a set notation | A sequential C type, and up to 4 lines on conflicts | Object, transactions, rule; answers questions |
| Gets | Which methods conflict, and a replicated Java object | A replicated type (CRDT) | Whether copies may run apart, with borders where they must talk |
| Scale | 3–9 methods; 1.4–54 s | 9 classic types; 26 s to 21 min | Up to 66 lines; under half a second |
| Bounded amounts | No: `withdraw` conflicts with itself and is ordered | No | Yes, through segments |
| Code | [Public](https://github.com/fhoushmand/Hamsaz-Replication), last push 2023 | [Public](https://github.com/hydro-project/katara), last push 2024, needs LLVM 11 | [Public](https://github.com/mwhittaker/enforced_invariant_confluence), last push 2022, tested on Ubuntu 14.04 |

I read the introductions and evaluations, not the proofs. I did not run the code, so whether it runs today is **unknown**. [Servois2](https://github.com/veracity-lang/servois2), a related tool, was pushed to in November 2026.

**Same and different.** All answer the question behind `npm run classify`, but with a solver where this project searches for a failing run. Hamsaz would call `take` exclusive. It cannot discover escrow. Lucy can express it.

**Why they are not in use.** *Authors:* Lucy is interactive because the problem is "undecidable in general". Hamsaz's blocking protocol "may not progress in case of node crashes". Lucy's runtime was built without fault tolerance. *Users:* I found none. *I infer:* each needs a second description of the program in another notation, and helps only people who already want copies.

**Numbers (measured on small clusters).** Lucy: "Increasing the fraction of decrements from 0% to 1% decreases throughput by a factor of 2". With only decrements it was two times worse than the ordered design. This project's p99 when a budget runs out is 1,177–1,301 ms as shipped, 245–580 ms patched, 272–308 ms central (simulated). Both say that the benefit lives in times of plenty.

**One caution.** Katara is often said to prove its results. When maps are involved it falls "back to using Rosette for verification with a large bound". By its Table 2 that covers 5 of 9 results.

**Do.** *Copy* Hamsaz's pairwise check as a solver behind `classify`. *Test* the atlas at 1%, 10% and 50% of calls that need the leader. *Stop* hoping a tool will find escrow for the user.

**Ask** Mohsen Lesani (associate professor, UC Santa Cruz), Shadaj Laddad (leads the Hydro research team at AWS, working on agents for distributed systems) and Michael Whittaker (engineer at Google): what stopped people from using it? Laddad's present work is the closest living rival to the idea that an agent writes the object and a tool checks it.

## 5. Checking a model against real runs

**What they did.** Both teams had a TLA+ model and production code. Trace checking asks if a recorded run is allowed by the model. This project tests its core against a sequential model. In its last commit I found no check of its failover model against recorded runs.

**MongoDB** ([2020 paper](https://arxiv.org/pdf/2006.00915)). Two engineers, ten weeks. It "applied trace-checking to only 5 handwritten tests and one randomized test. Only one handwritten test generated traces that passed". Taking a consistent snapshot of a program with many threads and locks was the hardest part, "costing roughly a month". A second attempt did the reverse and generated 4,913 tests from a model. One engineer, four weeks, 100% branch coverage, one real bug. In [2025](https://www.mongodb.com/company/blog/engineering/conformance-checking-at-mongodb-testing-our-code-matches-our-tla-specs) one author wrote: "But this whole experiment failed." and also "I still think trace-checking is worthwhile."

**CCF** ([paper](https://arxiv.org/pdf/2406.17455)). The first model took "approximately two engineer-months, spread over four months". The second took "approximately one engineer-week, spread over a two-week period". Six bugs came from the whole effort, not from traces alone. "All these bugs were fixed before they affected any end-users".

**Why it is not common.** *Authors:* cost, and a gap between model and code. *Users:* none; these are in-house methods. *I infer:* a small, single-threaded core makes the gap easier to close.

**For this project.** The core is deterministic and has one thread, so MongoDB's hardest problem is absent. *Copy* CCF's trace check for leader handoff and recovery, and MongoDB's test generation. Limit the first try to about two weeks. *Stop* if one ordinary handoff does not match by then. The only numbers to compare are efforts.

**Ask** A. Jesse Jiryu Davis (MongoDB), Heidi Howard and Markus Kuppe (both in Microsoft's group when the paper was written): which part of a leader handoff would you trace first?

## 6. Agents that repeat calls

All five are 2026 preprints. I read Limbo's main text and only the opening parts of the others.

| Study | Method | Finding |
|---|---|---|
| [Limbo](https://arxiv.org/pdf/2609.29095) (Jiapeng Li, Microsoft) | 25,930 episodes, nine models, simulated services | Lost reply: strong models duplicate 0.5%. Late commit: 56%. Keys on every write: 28% → 4%. |
| [Agent Recovery Gone Wrong](https://arxiv.org/pdf/2611.31554) (Trofimov, Novikov) | 200 sampled episodes, 143 decidable | 30 harmful, weighted 24.6%. In a small pilot "the model issues a new identifier for the same operation". |
| [RetryBench](https://arxiv.org/pdf/2610.15884) (Liu, Liu, Lu) | Tool wording varied | In one model correct key reuse fell from 39/40 to 10/40. |
| [UndoBench](https://arxiv.org/pdf/2610.05622) (Sah and others) | 5,760 runs, open-weight models | Simple retry duplicates in 53.33% of cases. |
| [Idempotency Is Not Recovery](https://arxiv.org/pdf/2611.23353) (Song Xu, UESTC) | Repeated effects with and without a fix | 0/200 against 117/200, at a seventh of the throughput. |

**Same and different.** Limbo's remedy is this project's idempotency key. In 432 late re-issues with the same key, none was duplicated. The difference is that agents choose keys badly, and that tools retry silently. Silent retries cut Limbo's exactly-once success from 72% to 50%.

**Why it is not solved in use.** *Authors:* when a call can take effect late, the contract explains 81% of the explained variation. For a plainly lost reply, the model explains more (53%). *Users:* not studied. *I infer:* most tools simply lack a key parameter.

**Numbers.** Those are experiments on simulated services. In the plan files I read, this project has no agent runs to compare.

**Do.** *Copy* the late-commit fault. *Test* agents against the keyed-call contract. *Stop* letting agents choose the key where the platform can derive it. Three risks follow: refuse unkeyed writes from agents; a stale `read` after an unclear failure will mislead them ("A read path that cannot see lagging effects is worse than none"); and `first: true` is unsafe in the hands of a caller that may be repeating itself.

**Ask** Jiapeng Li: do keys fixed by the system beat keys chosen by the model?

## 7. Relatives the surveys missed or treated briefly

- **Akka is the closest living relative.** In its [current SDK](https://doc.akka.io/java/key-value-entities.html), "ReadOnlyEffect permits local reads from replicated state, while Effect is handled in the primary region". The primary moves to the caller's region by default. The cost: "every move of an entity's primary need a response from every other region". [Replicated writes](https://doc.akka.io/concepts/multi-region.html) with CRDTs are a separate option. *Different here:* bounded amounts, merge and exclusive methods in one object, and a leader that moves by weighted demand, not on each foreign write. *In use?* It is sold. I found no adoption or latency numbers. *Test* its move rule as a rival policy. *Ask* Akka: how often do customers choose the pinned mode, and why?
- **Cloudflare itself.** The runtime source has `configureReadReplication`, and an experimental flag that "Enables routing to a replica on the client-side" ([flags](https://github.com/cloudflare/workerd/blob/main/src/workerd/io/compatibility-date.capnp)). The first pull request, "Add experimental method to create DO replicas", was [merged in November 2024](https://github.com/cloudflare/workerd/pull/2824). I found no announcement. The docs say that dynamic relocation of objects is [planned](https://developers.cloudflare.com/durable-objects/reference/data-location/). If both ship, the platform offers regional read copies and moving objects itself. *Ask* the Durable Objects team when.
- **Azure Durable Entities.** Another object with serial operations: "a single entity runs operations serially, one after another." The docs say they "prioritize durability over latency" ([entities](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-entities)). The [region guide](https://learn.microsoft.com/en-us/azure/azure-functions/durable/durable-functions-disaster-recovery-geo-distribution) describes active/passive failover, not copies that serve together.
- **Anna and Cloudburst.** Merging state close to functions. Last pushes: [April 2021](https://github.com/hydro-project/anna) and [December 2022](https://github.com/hydro-project/cloudburst). I found no stated reason.
- **[Observable atomic consistency](https://arxiv.org/pdf/1802.09462)** (Zhao and Haller, KTH, 2018). It joins mergeable types with totally ordered operations, on Akka. That is this project's merge plus exclusive split, without escrow. I read only the opening. It belongs in the database.

**Citations.** Semantic Scholar lists 21 papers that cite the Orleans paper. By title, none builds the same product. I could not list the papers that cite Orca.

## What I could not open or check

- Live Microsoft and ACM copies of the Orleans paper (403); I used an archived copy. Microsoft staff pages, and the pages of Bal, Howard and Houshmand.
- Whether any research code still runs. Adoption numbers for any relative.
- The source of "2 hours and $23" in `revival/agent-thesis.md`.
- Private demand. Issue threads show only people who write in public.

## Wrong or unsupported statements in the existing database

Table `prior_art` in `research/db/research.sqlite`. I checked only entries that touch these relatives.

| Key | Field | It says | The source says | Link |
|---|---|---|---|---|
| `mobility/orca` | relevance_why | "It lacks merge, escrow and a leader that moves toward its callers." | **Wrong** on the last point. The single copy is placed on the machine that uses it most, and can migrate. | [1998, §2.3](https://www.cs.cornell.edu/raoul/papers/tocs98.pdf) |
| `mobility/orca` | why | "It needed its own language and compiler" | **Too strong.** Povray used the runtime from C, and run-time counts alone nearly matched the full system. | [1998](https://www.cs.cornell.edu/raoul/papers/tocs98.pdf) |
| `agent-thesis/katara-crdt-synthesis` | what, why | "proves it matches"; "proved them automatically" | **Too strong.** Results that use maps are checked only up to a bound. | [§6](https://arxiv.org/pdf/2205.12425) |
| `graveyard/electric-rich-crdts` | relevance_why | "The best-informed team in the field cut it to survive." | **Unsupported.** The rewrite post never mentions reservations. | [2024 post](https://electric-sql.com/blog/2024/07/17/electric-next) |
| `graveyard/electric-rich-crdts` | why | "The reservations seem never to have reached users" | **Incomplete.** The first codebase had a bounded counter with transfers. | [source](https://github.com/electric-sql/vaxine/blob/main/apps/antidote/src/bcounter_mgr.erl) |
| `replicated-data/electric-v1` | why | "most applications did not need the strong promise" | **Unsupported.** The post says "Many applications would be happy with a simpler solution", about access rules. It still wants final local writes in the longer term. | [2024 post](https://electric-sql.com/blog/2024/07/17/electric-next) |
| `objects-actors/orleans-geo-replicated-actors` | why | Gives only the directory as the cause | **Incomplete.** The single-instance mode did not survive a region shutdown and was not fixed. | [#5153](https://github.com/dotnet/orleans/issues/5153) |
| `replicated-data/orleans-geo` | why | "removed in version 3.2.0 in April 2020" | **Date.** Merged 21 April; 3.2.0 was released 5 June 2020. | [release](https://github.com/dotnet/orleans/releases/tag/v3.2.0) |
| `objects-actors/akka-replicated-event-sourcing` | relevance_why | "It leaves out bounded quantities and exclusive methods." | **Incomplete.** True of the library. The Akka SDK does send non-read-only handlers to one primary. | [docs](https://doc.akka.io/java/key-value-entities.html) |
| `transactions/lucy-invariant-confluence` | why | "up to ten times the throughput" | **Incomplete.** Matches the abstract; the introduction says 10x to 100x. Missing: 1% decrements halves it. | [paper](https://www.vldb.org/pvldb/vol12/p14-whittaker.pdf) |

The same errors appear outside the database. `revival/README.md` and `PLAN.md` count ElectricSQL's escrow among relatives "shipped and withdrawn". It was not shipped as a product feature, as far as I found. `revival/README.md` dates Orca's run-time choice to 1988; the earliest source I opened that describes it is [from 1992](https://web.archive.org/web/2012/http://hjemmesider.diku.dk/~vinter/CC/tse92.pdf). It also puts CCF's "hours and tens of dollars" under trace checking. `agent-thesis.md` gives those figures for proving a model.
