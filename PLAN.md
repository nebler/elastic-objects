# How to push this: the prioritised plan

Rewritten 2026-12-25 after a fourth round: six experiments and four research studies. The earlier rounds are in the tables further down. Each line points at the file with the evidence. Times are simulated and costs are modelled unless marked. Nothing has run on real Cloudflare.

## Where we are, in five sentences

The primitive works in simulation and on a local Cloudflare runtime, and it has never overspent or oversold in a finished test. It has never run on real Durable Objects. Measured against what a competent team would build instead, one ordinary object with a writer that moves and a read copy per region, it wins in 1 of 27 cells, ties in 10 and loses in 16. The claim that it suits coding agents has no support: agents broke no rule with it, and none without it. Nobody has said they would use or pay for any of it, and the nearest earlier systems lacked users, not a working mechanism.

## What round four changes

**The wins were mostly not ours.** Two of the atlas's three wins came from a leader that follows its callers and from local reads. An ordinary object with a moving writer and read copies ties on both and costs 26 to 32% less. Akka sells that today, and Cloudflare's open runtime holds an experimental read-replica interface for Durable Objects. One win is left: a capped item drop at 3,000 calls a second, where writes in several regions at once exceed what one object takes. It rests on an assumed limit of 1,000 calls a second per object.

**What only this primitive does** is accept writes in several regions at once while keeping a bound. On votes and heartbeats a plain regional roll-up does as well. So the case is a bounded amount, written from many regions, faster than one object can take, with long periods of plenty. No such workload has a name yet.

**The agent claim is not supported.** 48 agents wrote 8 objects in three arms. None broke a rule, on the runtime or on a plain store. The runtime made objects a third as long, took four times the tool calls, and its documented setting for `typicalTake` made four objects miss a latency limit. Forked and restored agents need a convention for keys, not a new primitive.

**What holds up is the method.** The keyed-call contract (`ran: "no"` as a promise), the deterministic simulator, the mutants, and a model that is now compared with recorded runs by machine. This round they found four more ways in which a caller is wrongly told "did not run", and a real mistake in the budget benchmark's object.

**Round three said too much.** An audit opened the sources of 89 entries: 8 had a wrong label or a guess written as fact, no quote was invented, and a second scorer came out half a point lower. "The relatives were shipped and withdrawn" was wrong for ElectricSQL and too strong for Orleans. It is corrected here and in `research/revival/README.md`.

| Study | Finding | File |
|---|---|---|
| Atlas controls | With a moving writer plus read copies as a rival: 1 win, 10 ties, 16 losses. Auction bids: 5.7 / 301 ms against 5.6 / 304 ms (median / slowest 1%). The item drop at 3,000 calls/s survives: 0% refused against 27%. The ties need a short pause while an object moves; with one second more the elastic object wins the auction again. No fault runs. | `plan/atlas-controls.md` |
| Agent guard rail | 48 Claude Sonnet 5.6 subjects, 8 new objects, hidden checks that catch 16 of 16 wrong objects. Rule broken: 0 in every arm. Passed everything: 16 of 16 on a plain store, 14 with the runtime, 14 with the runtime and `explore`. The task text named most traps, so a small benefit cannot be told from none. | `plan/agent-guardrail.md` |
| Conflict table | 121 methods in 35 objects: 102 hand labels agree with the derived class, 14 are stricter than needed (none that users wait for), 5 too weak, one a real mistake: `settle` in `experiments/allowance-bench` records a false overrun. No `derive` command. Let `explore` run one copy a call ahead. | `plan/conflict-table.md` |
| Forked agents | Per 100 forks with random keys: 184 tasks done twice, 2,521 cents used twice. No contract violation. A convention removes all double work on today's runtime. A restored agent that repeats `first: true` can run one keyed call twice. | `plan/agent-forks.md` |
| Tests that see more | With real error text in the simulator: four ways in which `ran: "no"` is said about a call that ran, all small or latent. The worst needs a store that throws a coded text, which the failover patch does. Aimed faults need a fifth fewer runs than random and kill no more. 7 of 8 bad edits to cost, speed and state growth go unseen. | `plan/see-more.md` |
| Trace check | No new defect in the failover code. The known one shows in 30 of 100 recorded runs. The model's `destroy` and `reset` actions never occur in a test. Tests made from the model caught 8 code changes the random harness missed. | `plan/trace-check.md` |
| Nearest relatives | As a general product, a known dead end: the mechanism worked each time, users were missing. Orleans made automatic global placement a non-goal. Keep the keyed-call contract and the test method. | `research/relatives.md` |
| Industries | Shares of a bounded amount are old practice (prepaid phone charging). No industry was found that moved from one pool to shares that lend across regions. EBS kept one order book in three regions and gave it up in 2022. | `research/revival/industries.md` |
| Peer-to-peer, channels, grids, edge | A 2003 edge bookshop is the closest ancestor found. Payment-channel work gives a floor: takes minus refunds per region is the least that must be moved. | `research/revival/p2p-grid-edge.md` |
| Audit of round three | 9% of checked entries had an error. The ranking by blocker survives but is close to circular. Checkers often accept a wrong specification. | `research/revival/audit.md` |

## The plan, in priority order

### 1. Run it on real Cloudflare (about $0.21 and 10 minutes)
Still first, and now it decides more. Every number here is simulated or local. Only the owner can start it:

```
cd deploy/worker && npm ci && cd ../.. && node deploy/run.mjs smoke
```

Then the standard run (capped at $3.26). Two numbers matter most: how many calls a second one Durable Object really takes, and how long a write takes. The last surviving win needs one object to be the limit. If one object takes several thousand calls a second, that win is a tie. Rerun `node deploy/run.mjs local` first: the kit was rehearsed on an older commit.

### 2. Decide what this is (an hour of the owner's time)
Three honest options, from the evidence so far:
- **A research result.** Publish the primitive, the atlas with its losses, the controls, and the bug record. Stop product work. This is what the evidence supports today.
- **A narrow tool** for bounded amounts written from many regions faster than one object can take. Only if item 1 keeps the win and item 4 finds one team with that workload.
- **The method as the product:** the keyed-call contract and the test kit (simulator, mutants, model against runs) for ordinary Durable Objects. Nobody has asked for this either, but it needs no copies and no escrow, and every round has shown it finding real defects.

### 3. Stop overclaiming (a few hours)
- Add a licence file (the owner must choose it).
- Replace the README with the corrected draft in `launch/proposed/README.md`, then correct that too: no "built for agents", no "tight budget with moving demand", and the 1 / 10 / 16 table beside the 3 / 11 / 13 one.
- `runtime/README.md` suggests a `typicalTake` that made four objects miss a latency limit in a burst (`plan/agent-guardrail.md`). Fix the advice or the default.
- The budget benchmark of round one used an object whose `settle` records false overruns. Run it again with `settle` at the leader before quoting its overrun numbers.
- The docs site and `research/prior-art.md` do not have rounds two to four. Add Orca, geo-distributed Orleans, Akka's moving primary and the 2003 edge bookshop to the prior art.
- Decide the name. "Elastic" is a trademark risk; `launch/naming.md` has alternatives.

### 4. Find out who actually needs this (two weeks, only for the narrow tool)
Ask one question first: "Do you have one bounded amount that is written from several regions at once, faster than one object or one database row takes, and that is plentiful most of the time?" The segments in `plan/hot-objects.md` still apply, in this order: capped drops in games, shared job slots in workflow engines, stock holds on one popular item. Ask for a replay of the last incident, and compare a moving writer with read copies, the operator's own scheme, and ours on the same arrivals. Shopify's pool of unit rows and Cloudflare's own Waiting Room are the designs to beat (`research/revival/industries.md`).

Bar to continue as a product: three organisations with the problem, two design partners, one written commitment. If the bar is missed, choose the first or third option of item 2.

### 5. Keep the tests honest (a few days; worth doing under every option)
- Fix the four wrong "did not run" answers in `plan/see-more.md`: strip the code marks from the text a node dies with, and let `sequence` answer `unknown` as `call` does. The fixes were tried on a copy and are described, not delivered.
- Merge `experiments/see-more/see-more.patch` (the harness hears what callers hear; random and aimed faults in turn), after one full mutant run with it.
- Let `explore` run one copy a call ahead. It would have found the `settle` mistake.
- Add budgets to the harness for cost, speed and state growth: schedules cannot see those.
- Document the fork convention for agents next to the keys, and close the `first: true` trap.

### 6. Tell a few experts, with the honest story (after 1 and 3)
Lead with the method and the bug record, and with the negative results: the atlas, the controls and the agent experiment buy trust. The best single example is still the model checker written in Blood that found a double-apply defect which 200 random fault runs had passed, now confirmed by recorded runs. Send that to the Blood maintainers first (draft issue in `plan/blood.md`; add `plan/blood-failover.md` and `plan/trace-check.md`).

Hacker News does not allow generated text, so the owner writes that post personally.

### 7. On hold
- **Merging the two policy patches** (tails and adaptive). It was the largest lever of round two. The controls say its best case is a tie with a cheaper design, so it is not worth a week unless items 1 and 4 keep the narrow tool alive.
- **Failover.** The nine changes in `plan/blood-failover.md` come first, and finding 1 of `plan/see-more.md` must be fixed before the patch is merged, because the vault store throws the text that makes the router run a call twice. The step-by-step comparison of `experiments/trace-check/` belongs in CI once it is merged. Its `destroy` and `reset` paths are never exercised by a test.
- **New fields and commands:** no `slots()`, no `derive`, no pass for agents in the runtime.
- **The film.** Two cuts are paused with sources saved. Its story would have to change.

Small experiments that are worth an afternoon each if the narrow tool stays alive: the one rival that might take the last win (stock per region, read copies, trades at a moving home); the bookshop's rule for moving stock in place of the fixed 0.3 s in the tails patch; the floor from the payment-channel work as a yardstick for every share policy; "the site that will run dry first hands out the rest" from prepaid charging.

## What would change this plan

- **The real deployment disagrees with the simulation:** fix the model before anything else.
- **One Durable Object takes far more than 1,000 calls a second:** the last win is gone. Choose the first or third option of item 2.
- **Moving an object pauses it for a second or more on real Cloudflare:** the auction and promo ties become wins again, and the narrow tool has two more cases.
- **A team shows a bounded amount written from many regions faster than one object takes:** that workload becomes the benchmark and the demo.
- **Cloudflare ships read copies and moving objects:** the general product is theirs. What is left is escrow and the method.

## Decisions only the owner can make

1. Run the real Cloudflare test (item 1).
2. What this is: research result, narrow tool, or the method (item 2).
3. After `destroy`, a repeated keyed call that had run is told "no". Invariant 9 forbids that and `runtime/CONTRACT.md` allows it. Answering `unknown` changes the contract (`plan/see-more.md`, finding 3).
4. The licence.
5. The name.
6. Putting the docs site online.
7. Whether to contact anyone on the lead lists, and who.

## Round two, for reference

Superseded in part by round four: the wins named here mostly belong to a moving leader and local reads, which an ordinary design also has.

**The claim got narrower.** Round one said we win on "a tight budget whose demand moves between regions". The workload atlas does not support that: ad pacing, rate limits and prepaid wallets lose or tie at every load. The wins come from two other things: the leader moves toward the callers, so exact operations are near them, and reads and plentiful takes are local.

**The honest claim** (from `plan/tails.md`): a take is local while units are plentiful. When they run out it costs about what a central check costs. It never overspends. Do not claim fast takes to the last unit, or bursts as fast as leases.

**Much of the loss was our own policy, not the idea.** The copy forgot demand in half a second, reported refunds before it borrowed, and started copies for a single call. Two patches fix this. The atlas was measured without them, so its table must be run again once they are merged.

| Study | Finding | File |
|---|---|---|
| Workload atlas | Nine workloads, three loads, against the simplest standard design: 3 wins, 11 ties, 13 losses. Clear fit: a capped item drop with trading, read and traded from several regions. Possible fit: auctions and one-per-user claims below about 1,000 requests/s, while demand moves. Wrong tool: ad pacing, rate limits, wallets near empty, large presence lists, anything near 10 calls/s. No rule broken in 178 runs. | `plan/atlas.md` |
| Slow tails | 84–99% of the slow calls' time was a borrow waiting for refunds to be reported, or travelling. A patch brings the slowest 1% at the end of a budget from about 1,200 ms to 245–580 ms (central: 272–308 ms), and with an ample budget from 497 ms to 7 ms. Price: more wrong "none left" answers (23–29% of refusals under message loss or crashes), and a new message protocol. Fixes two defects that say "none left" too early. | `plan/tails.md` |
| Central until hot | Today's policy started 11 copies and moved the leader 101 times at a steady 10 requests/s. An adaptive policy starts as one node and adds copies only inside a cost cap: at most 35% over a central object, mostly under 20%. At 1,000 requests/s central turns away 37% of callers, adaptive none. One setting is left to the developer. Found a lost-write defect, now fixed in the runtime. | `plan/adaptive.md` |
| Seats, names, slots | Giving each copy its own seats is safe (320 fault runs) but is close to sharding with extra steps: one object per section sells more per second. Do not add a `slots()` field. The same idea fits table rows with strong locality (8 ms against 111 ms) and could sit behind the existing `exclusive({ key })`. | `plan/ownership.md` |
| Failover, model-checked in Blood | **Do not merge the failover patch yet.** The checker found a new defect that 200 random runs missed: a caller is told "did not run" about a call that ran, repeats it, and it is applied twice (reproduced on the patched core). The known hole is real, and the planned fix does not close it. A fix that passes is described. Takeover itself held in every complete search (up to 2 million states). 25 of 25 planted defects caught. | `plan/blood-failover.md` |
| Who has a hot object | Strong evidence that one writer sometimes hurts, weak evidence that this prototype beats what people already do, no verified buyer. Best leads: shared job slots for workflow engines (Cloudflare Workflows reports thousands of requests/s at one account object; they batch once a second), then stock holds on one popular item. No public case of a scarce balance losing sales because demand moved between regions. | `plan/hot-objects.md` |
| Literature | 51 sources. Recalling stock to one place when it runs low is a known remedy (and is step 4 of the tails patch). Per-key ownership that moves has precedents (Zeus, SLOG). Three costs can only be moved, not removed: the last unit behind a partition, a surprise burst, and two isolated copies wanting the same key. | `research/tails-and-ownership.md` |

## Round three, for reference: old ideas, and what agents change

Ten surveys of distributed-systems prior art (289 entries, in `research/db/research.sqlite`; summary in `research/revival/README.md`). They asked for three things, and round four did the first two.

- **Before merging the two patches (item 2), run two controls on the workload atlas:** one object that moves to its callers and never splits, and plain regional read copies. Round two's wins came from the leader following callers and from local reads. If no win survives both controls, merge and escrow are not what wins, and item 2 is not worth a week.
- **Test the agent claim on ourselves.** Ten small objects with hidden checks; an agent on a plain store, against an agent with this runtime, against an agent with the runtime and classifier feedback. If the runtime does not clearly help, "built for the agentic age" is not a claim we can make.
- **The demand question is still open.** Geo-replicated Orleans actors were removed in 2020 for a stated technical reason and have not returned. ElectricSQL's escrow was announced and, as far as we can find, never shipped. For user methods inside a coordination service we found no use. None of this proves weak demand, and none of it shows demand. Read the 2017 Orleans paper before item 4's interviews.

The surveys' verdict on "agents change which old ideas work": half right. It holds best for proofs of a short statement that people wrote and agents cannot change. It is weaker for model checks and generated tests, which only sample, and untested for derived method classes. Checkers often accept a wrong specification, so a person must own the rules. It does not hold for demand, operations or distance. Verification is where this project is strongest, and item 7 gains from it: tests generated from the model, and recorded runs checked against it.

## Round one, for reference

| Study | Finding | File |
|---|---|---|
| Benchmark | For metering LLM calls, one central object that starts the model call while it checks the budget beats us: no added wait at the median and 40–50% cheaper. Shipped defaults were badly tuned. | `plan/benchmark.md` |
| Demand | Spending controls are a real pain (56 public reports). Demand for a multi-region prepaid allowance is unproven. | `plan/demand.md` |
| Competitors | ThrottleKit's multi-region mode lets requests through past its limit (reproduced). The strong alternatives are ledgers, not rate limiters. | `plan/competitors.md` |
| Product prototype | Reserve / settle / release with expiring holds works behind a real LiteLLM proxy. Slow near the end of a budget. | `plan/allowance.md` |
| Deployment | A real Cloudflare test is one command. Needs the Workers Paid plan. Nothing is deployed. | `plan/deployment.md` |
| Failover | Three "vault" objects bring exact operations back about 4 s after the leader's region is cut off. Superseded in part by `plan/blood-failover.md`. | `plan/failover.md` |
| Blood | The model checker finds all 20 planted defects and compiles to a 16.6 KB module that judges the TypeScript runtime's runs. | `plan/blood.md` |
| Assurance | The stress harness catches about nine in ten planted bugs by itself. Nine real defects found and fixed. | `plan/assurance.md` |
| Launch | Lead with the bug record, not the big claim. | `plan/launch.md`, `launch/` |
