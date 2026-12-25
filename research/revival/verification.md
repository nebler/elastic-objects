# Verification, model checking and testing: what deserves a second look

Survey 8 of 10, written 2026-12-25. The 29 entries with sources are in [`verification.jsonl`](verification.jsonl). Numbers are the authors' own unless marked. Nothing was run for this survey.

**Short answer.** In this area the claim mostly holds. The main cost was skilled labour: writing models, linking them to code, and repairing proofs. Agents now do much of that. Three things did not get cheaper: deciding what must be true, knowing what the platform below really does, and the number of possible orders of events.

## Worth a second look

**1. Tests generated from the model.** MongoDB tried this in 2020 on its mobile sync library. The checker listed every path of a small model, and each became a test: 4,913 tests, 100% branch coverage. Handwritten tests reached 21% and a fuzzer 92%.
*Why now:* it needs full control of the program's choices. This project's core is deterministic, so it already has that. Nobody has tried it here.

**2. Checking recorded runs against the model.** MongoDB's other experiment failed: ten weeks, no model checked. The reasons were logging a threaded server, a model far more abstract than the code, and starting again for the next model. Microsoft's CCF team later made it work, with about two engineer-months for the alignment.
*Why now:* all three reasons are labour. In 2026 the Specular agents did it on six large projects and made 140 corrections to their models because traces disagreed. In one project the first model accepted 7 of 63 runs.

**3. Choosing faults by asking why a run succeeded.** Lineage-driven fault injection (2015) finds the messages that a good result depended on, and drops only those. It often needed ten times fewer runs than random faults. It required the research language Dedalus. Netflix had "simply too many applications to port".
*Why now:* no port is needed. The simulator here sees every message and write.

**4. A workload as the specification.** In Holt (MIT and NYU, December 2026) the developer writes a test program whose clients may do anything allowed. Agents then prove that no run of it can fail. They did this for etcd and found bugs that etcd's own tests, Antithesis and Specula had missed. After a change, 143 of 155 affected pull requests were proved again, most within an hour.
*Why now:* proof upkeep was what the Verdi authors called their primary challenge. The proof tool does not read TypeScript. The form of the specification is useful without it.

**5. Better dice.** Priority schedulers (PCT, 2010; PCTCP, 2018) hit rare orders more often than plain chance. In one ZooKeeper test it was up to 42 runs in 1,000 against 12. This owes nothing to agents. It was waiting for simulators that control the schedule.

## The pattern

Few ideas here failed outright. Most worked and were not taken up.

| What made it too expensive | Evidence | What agents remove | What stays |
|---|---|---|---|
| Learning the notation | Amazon: 2 to 3 weeks per engineer | Nearly all | Someone must judge the rules |
| Choosing what to leave out | Modex moved the work into a hand-written table | Much | A wrong omission hides a bug silently |
| Linking model and code | MongoDB: 10 weeks, given up | Most | Paths that no recorded run takes |
| Proof and its upkeep | Verdi: 530 lines of code, 50,000 of proof. IronFleet: 3.7 person-years | Most, for a token bill | Trusted assumptions: up to 138 for etcd |
| Another language | SDLvalid, IOA, Dedalus | The writing | Reading, hiring, libraries, speed |
| Too many orders | DEMETER on its predecessors: "often unable to explore completely any non-trivial" space | Little | A real limit |
| Finding the rules | Berkeley group, 2026: "the largest open problem" | Some: drafts from documents and issues | What the owner meant |

**Annotations were not always the obstacle.** SAMC and FlyMC needed 19 to 35 lines per system and still stayed in research. "Agents write the annotations" would not have saved them.

**The evidence on models disagrees, for a reason.** Asked once, 30 language models got at most 8.6% of TLA+ specifications right. Raw models score about 46% on agreement with real systems, and one recited the Raft paper instead of modelling etcd. Agents that run the checker and the real code in a loop do far better. In Specular's ablation, removing the formal model lost 45% of the bugs, and removing the trace comparison lost 14%. The checker is still needed. The person who drove it is needed less.

**New risks replace old ones.**
- *Cheating.* Without a check, one model cheated on 14% of proof tasks. The rules must be out of reach of the agent that must satisfy them.
- *A cheap proof of the wrong thing.* IronFleet's specification never required exactly-once handling. Others removed duplicate detection, and the proof still passed.
- *A shared misreading.* If one agent writes the code, the model and the test, all three can agree and be wrong.

## What this says about the failover defect

The story is "a model checker found what 200 random runs missed". It is true, but the lesson needs care. The takeover was right. The *answer to the caller* was wrong, and the simulator hid it by passing on a blander error than the real host. No number of random runs could have found it there. The model found it because it included what the caller is told.

The 2017 study of verified systems found the same shape: 16 bugs, none in the proved protocols, mostly where proved code meets the rest. So the first repair is a truthful simulator. More checking comes second.

## What to do next

1. **Experiment: model steps as tests** (idea 1). For each distinct step of the Blood quantity model, take a shortest path and drive the real `Copy` and `Leader` through it. Report branch coverage and mutants killed beside the random harness. *Stop if* it kills no mutant that survives today.
2. **Experiment: three schedulers, one budget** (ideas 3 and 5). Compare present random faults, a priority scheduler and lineage-chosen faults over all mutants at equal CPU time.
3. **Before any failover merge:** replay recorded runs of the patched core against the failover model, with crashes, elections and the answers given to callers. `plan/blood-failover.md` says this was never done. When a run disagrees, a different agent decides which side is wrong.
4. **An honest test of the method.** The planted defects were chosen by the author of the models. Give a fresh agent the code and `CONTRACT.md`, without `REVIEW.md` or the plans. Count how many recorded defects its models find. Specular is open source and could be the second contestant.
5. **Prototype: an object that ships with its judge.** The developer already writes methods and may write a `rule`. Add one general client and a small event log. The same rules then run in the simulator, in the model search, and on logs of the deployed object. PObserve at AWS is the nearest precedent, and needs a hand-written log parser per service. Here the runtime knows its own events, so the developer would write none. This is the most distinctive thing the project could build in this area. Demand for it is untested.

**Do not** port the runtime to Blood or generate it from a model. SDLvalid was dropped because its language was too strict for daily work, and PGo's generated Raft reached 21% of etcd's throughput. Amazon's ShardStore team first used modelling languages and moved the models into Rust so that engineers could maintain them. Keep Blood for complete search and for its independence.

**Read closely:** the MongoDB retrospective (an hour, the most useful), then Holt, sections 3 to 5, and Specular, sections 5 and 7.

## What I could not verify

- **The strongest 2026 results are recent preprints reported by their authors.** That covers Specular's bug counts and costs, and Holt. I did not run either tool or find an independent repetition. Holt reports one outside group that used it, unnamed.
- **I did not read most papers whole.** In the data, `abstract` means the abstract plus the sections I cite. `full` is used for short pages and posts.
- **The 2025 AWS article on correctness practices** refused automated access. What I say about it comes from a search excerpt and is marked so.
- **Why tools were not adopted is often my inference.** Only MongoDB, the Verdi authors, Netflix, Holzmann (SDLvalid) and the DEMETER authors say it themselves. I found no retrospective by the authors of IOA, MODIST, SAMC, Friday or DistAI.
- **What became of Netflix's service** after 2016 I could not find.
- **Repository activity** (IronFleet 2023, Verdi Raft 2023, Molly 2018, DistAI 2022) is the last push shown by GitHub today. It is weak evidence of use.
- **Not covered for lack of a source I could open or time to read it:** Murphi's retrospective, Disel, Aneris, Chapar's own paper, and chaos engineering beyond Netflix.
