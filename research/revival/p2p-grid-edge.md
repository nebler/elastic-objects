# Peer-to-peer, blockchains, grids and the edge

This survey covers the families that the first ten skipped. The 30 entries and their sources are in [p2p-grid-edge.jsonl](p2p-grid-edge.jsonl). Shared-memory languages, Linda, cloudlets and current edge platforms are in [mobility.md](mobility.md) and [graveyard.md](graveyard.md), so they are not repeated.

**Short answer.** One paper from 2003 is the closest ancestor of elastic objects that I found, and this repository does not mention it. The payment-channel community has studied "the share ran dry" for years, with real money. Its main result is that part of the problem has no cure, and that the size of this part can be worked out before you write a policy. Agents change little in this area: most of these systems lacked a buyer, or paid for distrust that this project does not have.

## Five ideas worth a second look

**1. The edge bookshop of 2003.** Gao, Dahlin and colleagues ran a shop on edge servers with five typed objects, one replication rule each. The inventory object splits the stock between servers, sells locally, and moves stock from the fullest server to the emptiest. That is this project's escrow, 23 years ago. They also measured the wrong "none left" answer. It came close to zero when moving stock took much less time than the gap between orders. I found no product that used it. *Why now:* the obstacle was one hand-made object per kind of data, which an agent can write and test.

**2. Legion's mapper.** Legion's tasks declare read, write or reduce. Those are this project's read, exclusive and merge. All placement choices sit in a separate mapper, and a bad mapper can make a program slow but never wrong. *Why now:* an agent can write and time many mappers, and mistakes are harmless. This project's placement rules are built in.

**3. Split demand into a circulation and a one-way part.** Spider's theory says that a finite share can serve balanced demand for ever, and one-way demand never, however large the share. *Why now:* the project already has recorded and generated traces, so this is only arithmetic.

**4. CoSplit.** It reads a smart contract and works out which changes commute and which need ownership. That is the choice between merge and exclusive, found by a program. It was tested inside a real chain's code. *Why now:* it joins the four surveys that want method classes derived, with ownership per row added. Its fate is a warning: Zilliqa's shards were mostly idle and were removed in 2023.

**5. Guess that it fits, then check the batch.** Aptos sells limited items from one counter in parallel. Each transaction assumes that there is enough, and the engine checks in order afterwards. *Why now:* it is in production. It rivals adding copies inside one region, and it needs no shares.

## What the channel builders know that this project does not

A channel holds money that only its two ends can use. When payments go one way, one end runs dry. Four results could be tried in the simulator.

**1. Know the floor before you judge the policy.** For each region, count units taken minus units refunded there. That is the least that must be shipped in. A budget that is only spent is all one-way, so every unit has to travel once.
*Try:* report the floor for each trace, and beside it the units that moved more than once. Only the second number is waste. If waste is small in a losing cell of the atlas, no refill rule will win that cell.

**2. Lend less, in fewer places.** River, a payment company, cut its locked capital from 315 to 151 BTC. Payment success and volume went up afterwards. That is one company and no controlled test. Phoenix replaced dozens of channels per user with one, because scattered money made cost impossible to predict. Pickhardt's 2026 theory says that pools with more members reach more payments with the same capital.
*Try:* halve the total on loan until the slowest calls get worse. Then compare a share in every copy with one share per region.

**3. Put a price on every move, and test doing nothing.** In a study of a relay node, no refill rule beat doing nothing unless each payment earned enough. A rule with fixed marks moved money when there was no need.
*Try:* charge the simulator for each trip and each unit moved. Compare four rules: borrow only when empty; today's low-water mark; a low and a high mark; marks set by recent demand.

**4. Keep demand away from a share before it is empty.** Some nodes lower the largest payment that they accept as a channel drains. Flash sends large payments another way, because under 10% of payments carry over 94% of the volume. Spider also found that a one-way burst can leave the network stuck after the burst is over.
*Try:* send a take straight to the leader when it is larger than some part of the local share. Then run a one-way burst, stop it, and time how long local service takes to return.

**What does not carry over.** Channels need cycles, swaps and watching services because the parties distrust each other and settlement is slow. Here the leader can move units between any two copies. `plan/tails.md` already found that free loans from the nearest neighbour would only cut the slowest 1% from 257 to 243 ms, and that refilling earlier did not help. So clever routes between copies are not worth building. The open questions are how much to lend, to how many, and when to stop.

## The pattern

**Splitting works for things with one owner.** Buterin says it of channels and of Plasma. Guerraoui and colleagues prove it: a payment needs no consensus if one party can spend, and needs agreement among k parties if k can. State that everybody changes went back to one sequencer each time.

**Many of these systems paid for distrust.** Pond's signatures, Plasma's exits, the cheating problem in peer-to-peer games and the traffic of storage on home machines all come from strangers holding the state. With trusted servers the simpler design wins.

**The recovery path killed the cheap path.** Plasma was cheap until everybody had to leave at once. Pond's routing worked until nodes came and went. Berkeley's answer was to repair on a timer and to keep correctness apart from speed.

**Following load needs steady load.** Charm++ moves objects by recent measurements. Its authors say that this works when load changes slowly, or suddenly but rarely. In one test of a fast game with regions, players changed servers every 10 seconds.

**The buyer was missing.** Analysts say this of MobiledgeX. Zilliqa's shards sat idle. The Globus team could not raise money for its toolkit, and kept the hosted service. This is the same finding as in the first ten surveys.

**Easy models lost to MPI.** It covered every need at once, and people accepted the work. Agents make that work cheap, which helps the hard model more than the easy one. This runtime should therefore sell the rules it enforces, not the lines it saves.

**Giving up exactness worked when the error was on the safe side.** The bookshop said "may be delayed" when unsure. The games read slightly old copies and kept writes in one place.

I name human effort as the main blocker in only 4 of the 30 entries, plus one for a new language. No entry scores 3 for what agents unlock.

## What to do next

1. **Work out the floor per trace** (result 1 above). It costs almost nothing and may explain the atlas's losses.
2. **Repeat the bookshop's experiment.** All demand goes to one of three copies, with 2, 4 and 6 units each. Plot wrong refusals against the time to collect units divided by the time between takes. If one curve fits, it can replace the fixed 0.3 s of demand at which the tails patch calls shares in.
3. **Use Shard Scheduler's rule as a control.** An object moves to its callers as part of a call and never splits. Round three asked for exactly this control.
4. **Prototype a placement interface.** One function sees only measurements and decides start, stop, move, lend and recall. First show with the stress harness that a random policy breaks no rule. Then let an agent tune one.
5. **Read closely:** Gao and others 2003, sections 3.3.4 and 4.4; Spider, sections 5 and 7.4; the Legion paper of 2012; CoSplit, sections 3 and 4.

## What I could not verify

- **Pages that I could not open:** Raiden's 2022 status post, Eco's "Adieu, State Channels", the original channel-factory paper, Akamai's technical paper, the Mojo Nation paper, and a chapter on ACDN, an early edge platform. ACDN, PAST, Perun, Spawn and Popcorn have no entry of their own.
- **Most papers were read in part.** I read the abstract and the passages used. Only two short pages are marked `full`. A script checked that every quote appears in the fetched text.
- **"I found no deployment"** means only that. For the bookshop, Flash, Spider and Shard Scheduler no source says why they were not taken up.
- **CoSplit on the live network.** The paper describes the integration. I could not confirm that the main network ran it. The account of the idle shards comes from an exchange's page that quotes Zilliqa.
- **Macrometa.** Its site redirected to cosyne.ai on 2026-12-25. I do not know whether it ended or changed its name.
- **How Akamai's Java service ended,** and whether MobiledgeX really ran out of money. The second is an analyst's guess.
- **The channel numbers** come mostly from simulations by the authors. River's are its own, for its own traffic.
- **The match to this project** comes from reading `escrow.ts`, `leader.ts`, `copy.ts` and `plan/tails.md`. I ran nothing.
