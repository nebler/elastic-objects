# How to push this: the prioritised plan

Rewritten 2026-12-25 after a second round of seven studies, with a section added after a third round of ten prior-art surveys. The first round's nine studies are in the lower table. Each line points at the file with the evidence. Times are simulated and costs are modelled unless marked. Nothing has run on real Cloudflare.

## Where we are, in five sentences

The primitive works in simulation and on a local Cloudflare runtime, and it has never overspent or oversold in a finished test. It has never run on real Durable Objects. Measured against the simplest thing an engineer would build instead, it wins in few places: 3 of 27 cells, with 11 ties and 13 losses. Two patches from this round remove much of what made it lose, but they have not been merged or tested together. Nobody has said they would use or pay for any of it.

## What changed in round two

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

## What round three adds: old ideas, and what agents change

Ten surveys of distributed-systems prior art (289 entries, in `research/db/research.sqlite`; summary in `research/revival/README.md`). They change the order of work in three ways.

- **Before merging the two patches (item 2), run two controls on the workload atlas:** one object that moves to its callers and never splits, and plain regional read copies. Round two's wins came from the leader following callers and from local reads. If no win survives both controls, merge and escrow are not what wins, and item 2 is not worth a week.
- **Test the agent claim on ourselves.** Ten small objects with hidden checks; an agent on a plain store, against an agent with this runtime, against an agent with the runtime and classifier feedback. If the runtime does not clearly help, "built for the agentic age" is not a claim we can make.
- **The demand question is still open.** Geo-replicated Orleans actors were removed in 2020 for a stated technical reason and have not returned. ElectricSQL's escrow was announced and, as far as we can find, never shipped. For user methods inside a coordination service we found no use. None of this proves weak demand, and none of it shows demand. Read the 2017 Orleans paper before item 4's interviews.

The surveys' verdict on "agents change which old ideas work": half right. It holds best for proofs of a short statement that people wrote and agents cannot change. It is weaker for model checks and generated tests, which only sample, and untested for derived method classes. Checkers often accept a wrong specification, so a person must own the rules. It does not hold for demand, operations or distance. Verification is where this project is strongest, and item 7 gains from it: tests generated from the model, and recorded runs checked against it.

## The plan, in priority order

### 1. Run it on real Cloudflare (about $0.21 and 10 minutes)
Unchanged, and still first. Every number here is simulated or local. Only the owner can start it:

```
cd deploy/worker && npm ci && cd ../.. && node deploy/run.mjs smoke
```

Then the standard run (capped at $3.26). If real storage writes are much slower than the assumed 2 ms, items 2 and 5 change. Rerun `node deploy/run.mjs local` first: the kit was rehearsed on an older commit.

### 2. Merge the two policy patches, then measure again (about a week)
This is the largest lever found so far, and it is engineering, not research.
- Merge `experiments/tails/patches/runtime.patch` and `experiments/adaptive/adaptive.patch` by hand. Both change `copy.ts`, `leader.ts`, `node.ts` and the stress harness, and nobody has run them together. `adaptive.patch` no longer applies cleanly, because its lost-write fix is already in the runtime.
- Then a review round, the full mutant run, and the workerd tests.
- Then run the atlas and the budget benchmark again on the merged runtime. Only that says whether the losing rows became ties.

The owner should decide three things the patches change: reads at a copy may be about half a second old instead of about 50 ms; more wrong "none left" answers when messages are lost; old and new nodes cannot be mixed in one deploy.

### 3. Stop overclaiming (a few hours)
- Add a licence file (the owner must choose it).
- Replace the README with the corrected draft in `launch/proposed/README.md`, and put the honest claim above into it. Remove "tight budget with moving demand" as a selling point until item 2 says otherwise.
- Put the docs site online (needs the owner's go-ahead). Chapters need the round-two results first.
- Decide the name. "Elastic" is a trademark risk; `launch/naming.md` has alternatives.

### 4. Find out who actually needs this (two weeks)
Aim at the segments in `plan/hot-objects.md`, in its order: workflow engines that hand out shared job slots, then stock holds on one popular item, then capped drops in games, which is the atlas's clearest fit. Each segment has three questions there. Ask for a replay of the last incident before building anything, and compare one tuned writer, the operator's own scheme, and ours on the same arrivals.

Bar to continue as a product: three organisations with the problem, two design partners, one written commitment. If the bar is missed, this stays a research project, which is still worth publishing (item 5).

Do not build more of the gateway allowance, ad pacing, or a seat field.

### 5. Tell a few experts, with the honest story (after 1 and 3)
Lead with the method and the bug record. The best single example is now this round's: a model checker written in Blood found a double-apply defect in a failover design that 200 random fault runs had passed. Send that to the Blood maintainers first (draft issue in `plan/blood.md`; add `plan/blood-failover.md`). The atlas, with its 13 losses, belongs in the post: it buys trust.

Hacker News does not allow generated text, so the owner writes that post personally.

### 6. Failover, done properly (two to four weeks, only if item 4 says go)
The nine changes in `plan/blood-failover.md` come first: answer `unknown` after a superseded write, a census of leaders and copies before `destroy` and `reset`, and the rest. Then merge by hand (three hunks conflict), then check the merged code against the Blood model with recorded runs. Liveness has not been checked at all.

Also still open from round one: record "the call was sent" before sending. The mark's rule passed the model check (221,236 states).

### 7. Keep the tests honest (ongoing)
- Make the simulator pass the host's real error text on. Hiding it is why random testing missed the failover defect.
- The stress harness missed this round's lost-write defect and catches 2 of 6 of the adaptive patch's mutants. Teach it the schedules.
- Run the Blood oracle and the reference model against the real deployment.

### 8. The film (when memory allows; needed for a public launch, not for item 5)
Two cuts are paused with sources saved. Render one at a time. Its story ("windows multiply, tickets cannot") still holds; a drop with trading would match the atlas better than a seated venue.

## What would change this plan

- **The real deployment disagrees with the simulation:** fix the model before anything else.
- **The merged patches do not move the atlas:** the primitive is a niche tool for drops and auctions. Publish it as research and stop product work.
- **An operator shows an incident that a tuned single writer cannot handle:** that workload becomes the benchmark and the demo.
- **Interviews find nobody:** stop product work; publish the primitive, the checker and the bug record.

## Decisions only the owner can make

1. Run the real Cloudflare test (item 1).
2. Whether to merge the two policy patches, given what they change (item 2).
3. The licence.
4. The name.
5. Putting the docs site online.
6. Whether to contact anyone on the lead lists, and who.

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
