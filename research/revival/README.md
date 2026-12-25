# Old ideas worth a second look

Ten surveys of distributed-systems prior art, written on 2026-12-25 by ten agents working apart. Each got [the same brief](BRIEF.md) and one area. Together they hold 289 entries and 570 sources, loaded into [`research/db/research.sqlite`](../db/README.md).

Round four checked this summary. [audit.md](audit.md) opened the sources of 89 entries and scored them a second time, and [`../relatives.md`](../relatives.md) read the nearest relatives in full. This page was corrected on 2026-12-25 where they found it wrong: eight entries had a wrong label or a guess written as fact, 184 of 185 quotes were found word for word, and three sentences here said more than the sources do. Round four also added two surveys, [industries.md](industries.md) and [p2p-grid-edge.md](p2p-grid-edge.md); the counts on this page are the first ten only.

The question: many good ideas failed, or worked and were never taken up. Did some of them die of human cost, and does that change now that agents write, check and migrate most code?

## The answer

**Half right.** Agents made it much cheaper to produce proofs and models *when people have fixed a short, correct statement and a machine checks the result against it*. A checker that accepts is not enough: in one independent study only 42.3% of accepted specifications passed three checks of meaning. They did not make it cheap to decide what a system should do, to run it, or to find a buyer. So the test for an old idea is not "was it too much work?" but "was the work checkable?" ([agent-thesis.md](agent-thesis.md) has a seven-question rubric.)

The scores follow the same order, but they are not evidence for it: the score asks how much of the blocker agents remove, so the blocker nearly decides it. They are the surveys' own judgement on a scale of 0 to 3. A second scorer kept the order on 89 entries and scored 0.53 lower on average, never higher ([audit.md](audit.md)).

| Main thing that held the idea back | Entries | Mean score for what agents unlock |
|---|---|---|
| Proofs and specifications cost too much | 28 | 2.14 |
| Too much to write, annotate or get right by hand | 65 | 1.86 |
| Needed a new language or a rewrite | 30 | 1.37 |
| Too hard to run or debug | 14 | 1.14 |
| No tools, libraries or hosting | 46 | 1.09 |
| Performance of its time | 15 | 0.80 |
| Pricing, licence or company | 31 | 0.65 |
| A real impossibility, or a trade-off nobody wants | 22 | 0.59 |
| Hardware of its time | 8 | 0.13 |

- Only 9 of 289 entries got the top score. 55 got zero.
- Ideas that **failed** outright average 0.90, and ideas that **were not taken up** 1.46. About half of that gap is the mix of blockers. Choose by blocker, not by status. For most unadopted ideas we only know that we found no use.
- Of the nine top scores the second scorer kept four: invariant search, proof repair, Verdi and Holt. In all four a proof checker rejects bad work.
- By area, verification scores highest (1.86) and the industry graveyard lowest (0.79). Products mostly died of money, owners and missing demand.

## What several surveys found on their own

These carry more weight, because agents that could not see each other arrived at them.

1. **Derive the method classes; do not ask the author for them** (four surveys: replicated data, languages, transactions, agent thesis). From an object and its rules, a solver finds which pairs of methods conflict (Hamsaz 2019, Lucy and Servois 2018), or builds the replicated type from a plain one (Katara 2022). The obstacle was writing the object a second time in the solver's language. An agent can do that and keep it in step. For this project it would replace "the author picks read, merge or exclusive" with "the tool shows which ones need order", and it could show which `exclusive` methods pay latency for nothing.
2. **Check the model against recorded runs, and generate tests from the model** (verification, agent thesis, durable execution). MongoDB gave up on the first after ten weeks of labour, and got 100% branch coverage from the second, on its mobile sync library and not its server. Microsoft's CCF team checks 316 recorded traces in 14.5 seconds, and tied its second model to real runs in about one engineer-week; its "two hours and $23" is for its hardest proof, not for this. This project's core is deterministic and it has a model checker, so the hard part is done. The failover model has never been compared with a recorded run.
3. **The closest relatives of an elastic object did not last, for different reasons** (objects, replicated data, graveyard, group communication). Geo-replicated actors in Orleans (2017) were removed in 2020: the stated reason is a clash with the new grain directory, the team said it would come back, it has not, and the maintainer later made automatic global placement a non-goal. ElectricSQL described escrow with shares that move toward demand in 2022 and, as far as we can find, never shipped it; in 2024 it replaced the whole system and did not say why escrow went. For user methods inside a coordination service (2012, 2015) we only found no use. Weak demand is a fair suspicion, not a finding. [`../relatives.md`](../relatives.md) adds what the surveys missed: Akka sells local reads and a primary that moves to its writers today, and Cloudflare's open runtime holds an experimental read-replica interface for Durable Objects.
4. **Orca did a form of "central until hot" by 1992** (mobility, languages). The language dates from 1988; the paper that describes a runtime counting reads and writes to place copies is from 1992. Its compiler sorted operations into reads and writes, its runtime chose between one copy and copies everywhere from the ratio, and it moved a single copy to the machine that used it most. `research/prior-art.md` does not mention it.
5. **Changing code while old state lives on is the unsolved part** (durable execution, agent thesis, replicated data). Upgrade functions per type (Thor 2003) and two-way translations between versions (Cambria 2020) are the candidates. Copies of one object will run mixed versions during every deploy.
6. **Agents are a new kind of caller** (mobility, agent thesis, objects, transactions). They retry, they are forked and restored with their keys and budgets, and they do not remember last week's reason. That asks for calls that are safe to repeat by default, permits that can be split between child agents (Telescript 1994, macaroons), undo steps written ahead of time, and rules that refuse at compile time.

## What to look at next, in order

Cheap things that could change the direction come first.

1. **Two controls for the workload atlas.** One object that moves to its callers and never splits; and plain regional read copies of an ordinary object. Round two's wins came from the leader following callers and from local reads. Only wins that survive both controls belong to merge and escrow. If none survive, stop building them. (From [graveyard.md](graveyard.md).)
2. **Is the guard rail worth it to an agent?** Ten small objects with hidden checks. Three arms: an agent on a plain key-value store, an agent with this runtime, and an agent with the runtime and classifier feedback. Count rule violations that reach the hidden check. If the runtime arm is not clearly better, "agents make this usable" is false here. (From [agent-thesis.md](agent-thesis.md).)
3. **A conflict table for the example objects.** Use `explore` to find which pairs of methods go wrong when run apart, and compare with the hand-chosen classes. Then try a solver on the field types. (From [languages.md](languages.md), [replicated-data.md](replicated-data.md), [transactions.md](transactions.md).)
4. **Make the tests see more.** Pass the host's real error text through the simulator; replay recorded runs against the failover model; generate tests from the model; try priority schedules instead of plain random ones. (From [verification.md](verification.md).)
5. **Fork and roll back the agents of the swarm example** in the simulator, and count double work and lost units. (From [mobility.md](mobility.md).)
6. **Read closely:** the 2017 paper on geo-distributed Orleans (it already sells stock without overselling), Orca, Hamsaz, the CCF trace-validation paper, Katara, Limbo, and ElectricSQL's 2022 post.

## Neighbouring primitives that came up

Not recommendations yet. Each needs the rubric applied and a demand check.

| Idea | From | One line |
|---|---|---|
| Sequential class in, elastic object out | Katara, Hamsaz | The author writes a plain class and its rules; an agent proposes fields and classes; a judge rejects |
| An object that ships with its own judge | P, trace checking | The same rules run in simulation, in the model search and on deployed logs |
| A replaceable replication policy per object | Globe, Sapphire, Delos | Agents write a policy for one object; the simulator rejects bad ones; a seal-and-swap step changes it live |
| Permits for callers that can be forked | Telescript, macaroons | A budget or claim that a parent splits between child agents and that survives a restore |
| Fresh local reads by lease | Quorum leases, Bodega | The missing option between an old read at a copy and a trip to the leader |
| Upgrade functions for stored state | Thor, Cambria | The agent writes old-to-new for each changed type and tests it on real snapshots |
| Promise pipelining to a far leader | E, Cap'n Proto | A chain of dependent exact calls in one round trip, with no copies at all |
| Answer now, settle later | Bayou, Gallifrey | A fourth method class: a tentative answer with a check and repair code |

## Limits of these surveys

- **Most sources were read in part.** 221 of 570 are marked read in full; 319 as abstract plus the passages used; 30 second-hand. Several agents checked by script that every quote appears in the fetched text. Nobody read 289 papers whole.
- **"Never adopted" often means "we found no use".** Where the reason is the agent's inference, the entry says so.
- **The strongest evidence about agents is the newest.** Most 2026 results are preprints with the authors' own numbers. No survey found a study that measures how often merge functions, compensations or state upgrades written by agents are correct. CoAgent generates compensations, but reports only end-to-end results.
- **Entries overlap.** About 27 subjects appear two or three times, and in 15 of them the surveys disagree on status or blocker. The database keeps all of them, and the averages count them each time.
- **Nothing was run.** Every "try" is a hypothesis.

## Queries

```sh
sqlite3 -header -column research/db/research.sqlite "SELECT name, year, area, status, blocker, score FROM revival_candidates LIMIT 40"
sqlite3 -header -column research/db/research.sqlite "SELECT name, year, why FROM prior_art WHERE status = 'failed' AND blocker = 'fundamental'"
sqlite3 research/db/research.sqlite "SELECT name, try FROM prior_art WHERE relevance = 3 AND try IS NOT NULL"
```
