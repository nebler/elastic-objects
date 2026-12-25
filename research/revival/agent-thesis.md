# Automating distribution, and what agents change

Area 10. The 28 entries are in `agent-thesis.jsonl`. Numbers below are other people's reported results. Many are 2026 preprints. "My judgement" marks what is mine.

## Verdict on the round's claim

**Half right.** Agents have made one thing much cheaper: producing code, models and proofs *when a machine can reject a wrong one*. They have not made it cheap to know what the system should do, or to trust a change nobody can check. In the older attempts, that second part is usually what was left for people. So ask of an old idea not "was it too much work?" but "was the work checkable?"

## Worth a second look

1. **Synthesis of replicated types from ordinary ones (Katara, 2022).** A sequential type and a short conflict rule go in, a proved replicated type comes out. Its limit was a hand-made search grammar. *Why now:* an agent can propose shapes outside the grammar while the solver still judges. Nobody has added bounded amounts, which is this project's part.
2. **Inductive invariants (Ivy, Endive and others).** Finding the rule that proves a protocol for any number of nodes often took weeks to months. *Why now:* IC3Syn (2026) pairs a model with a classic search and reports all 29 protocols solved. The model alone failed.
3. **Models checked against real runs.** *Why now:* Microsoft's CCF team reports about 2 hours and $23 to prove its hardest protocol model, and 20 minutes and $3 to repair the proof. Recorded runs tie the model to production code. Before, neither was affordable for most teams.
4. **Two-way schema translations (PRISM, Cambria).** Each change is written in a small language that a tool can check. *Why now:* agents write the translations; the tool finds the loss.
5. **Protocol optimisers (Hydro rewrites, DistOptimize).** Proven rules spread a protocol over machines. *Why now:* the choice of rules is automated and has been tried on protocols used inside AWS. Porting to its framework is the remaining cost.

## Why the earlier attempts ended as they did

- **They hid what had to be decided.** Coign and J-Orchestra split programs well. Neither could say what a call means when the other half is gone.
- **They guessed intent from code.** Pingali calls automatic parallelisation, outside dense matrix loops, a "complete failure": compilers are bad at raising the level of abstraction. SQL succeeded because people wrote at that level to begin with.
- **They added a second thing to maintain.** CASE diagrams and new languages (Wing, Darklang) are examples.
- **Some ended for business reasons.** Wing says its buyers did not see developer experience as critical. OtterTune's founder blames how another company treated them, not the technology. Do not cite it as proof that tuning fails.
- **What succeeded was narrow and safe to get wrong.** Index advisors, Autopilot and Slicer change speed, not answers. Even so, Google says getting Autopilot widely adopted "took significant effort".

By main blocker, 12 of the 28 died or stalled on human effort (writing, proving, or learning a language). The other 16 did not.

## What agents can do now: measured

| Task | Result | Source |
|---|---|---|
| Model real code in TLA+, one attempt | Near-perfect syntax; about 46% match to the code, 41% on invariants | [SysMoBench](https://www.sigops.org/2026/can-llms-model-real-world-systems-in-tla/) |
| Same, with trace and checker feedback | 249 bugs in 48 systems; 89 reported upstream, 68 confirmed. On five systems 62 bugs, against 2 for the bare agent | [Specula](https://arxiv.org/abs/2607.25333), [review](http://muratbuffalo.blogspot.com/2026/08/specula-scaling-formal-specifications.html) |
| TLA+ from plain English | At most 8.6% correct in meaning (30 models, no agent loop) | [study](https://arxiv.org/abs/2606.05792) |
| TLA+ proofs of real specifications | Best agent proved 31 of 70 | [TLAPS-Bench](https://arxiv.org/abs/2611.02849) |
| Code with proofs from a given specification | 82% Dafny, 44% Verus, 27% Lean (2025) | [vericoding](https://arxiv.org/abs/2509.22908) |
| Verus proofs for real systems code | Best model 92% with experts' helper lemmas, 87% without; 41% on the hardest project | [VeruSAGE](https://arxiv.org/abs/2512.18436) |
| Verus specifications | Only 42.3% of those the verifier accepted passed all three meaning checks | [VerusEval](https://arxiv.org/abs/2610.26464) |
| Fix distributed bugs from the symptom | Best model 51.6% on the hardest tier; another reached 67.7% when given logs and traces | [DDBench](https://arxiv.org/abs/2608.14863) |
| Locate such bugs | 95% when the report names the method, 65.6% when it is opaque with no stack trace | [DistDebug-Bench](https://arxiv.org/abs/2611.03523) |
| Textbook concurrent programs | 77% at the first try, 91% within three | [CONCUR](https://arxiv.org/abs/2603.03683) |
| Whole-repository migration | 28 of 520 runs passed every stage | [SWE Refactor Bench](https://arxiv.org/abs/2608.23564) |
| Not repeating a write after a lost reply | 0.5% duplicates if a read-back can tell; 56% if the first write is still in flight. A key offered on every write cut the overall rate from 28% to 4% | [Limbo](https://arxiv.org/abs/2609.29095) |

I found no measured study of agents writing CRDTs or compensations.

**Reports from teams.**
- *Datadog* moved a live routing service from FoundationDB to PostgreSQL with agents working one method and one failing test at a time. Broader tasks went "consistently worse". Old and new ran side by side for weeks. Its lesson: the test suite is the ceiling for trust.
- *1Password* (read in a summary) changed 3,000 call sites in hours, but agents kept getting the order of schema changes wrong, even when told the order.
- *Perplexity* (read in a news report) says two engineers and many agents built a storage engine in two months. It is eventually consistent, which avoids the hardest part.
- *ParticleDB* is the warning. [Jepsen](https://jepsen.io/analyses/particledb-1.1.4) found lost committed writes on one healthy node. The site claimed a TLA+ proof that was never shown. "LLM tooling repeatedly claimed that bugs had been fixed when, in fact, they had not."
- *EPFL* had an agent find two new consensus protocols for an estimated $199 and $85. The proof step refuted the chosen candidate of both searches.

## Blockers, by how far agents move them (my judgement)

| | Blocker | What happens |
|---|---|---|
| **Removed, mostly** | Boilerplate, stubs, annotations; learning a notation; proof search and repair under a fixed statement; test and fault generators | Cheap, because a tool rejects errors |
| **Moved** | Writing → reviewing. Proof → specification. Protocol design → choosing the goal. Migration → proving nothing changed. Operations → deciding what the agent may do alone | The new bottleneck is a person's judgement. One working paper on 718 firms, read in a news report, has review taking 49% longer after agents arrive |
| **Made worse** | Trust signals (docs, claims of proof); volume of code; reluctance to adopt a small new language with few examples | A finished look no longer means finished work |
| **Untouched** | Distance; the last unit behind a partition; partial failure; undecidability; cost per request; a customer who will not pay | Same answer as before |

## The rubric

Take one old idea. Answer in order. Each question can end it.

1. **What did people still have to do?** Name the work, not "complexity". Cite someone who was there.
2. **If that work were free and perfect, would it win?** If physics, price or lack of a buyer still stops it: **score 0**.
3. **Can a machine reject a wrong result, without a person?** Yes, for all cases: go on. Only by sampling: **at most 2**. No: **at most 1**.
4. **Who writes the statement being checked, and is it short enough to read?** Under a page, in the user's own terms: keep the score. Otherwise subtract one.
5. **What does a wrong answer cost?** Only speed: keep. Broken data: the check must run before release, or subtract one.
6. **Do agents make the idea unnecessary?** If its value was saving typing: subtract one.
7. **Does it survive the second month?** Something must re-check it after each edit. If not, subtract one.

Start at 3; floor at 0. **3** try now. **2** try with the checker built first. **1** borrow a part. **0** leave.

| Idea | Work left to people | Checkable? | What agents change | Score |
|---|---|---|---|---|
| Machine-checked protocol proofs | Invariants, proof, repair | Fully, for the model | Most of it. Tying model to code remains, by traces | 3 |
| Per-operation consistency (RedBlue, Indigo) | Stating invariants, labelling operations | Partly: counterexamples found, safety rarely proved | Agent labels, tool attacks the labels. A missed invariant stays missed | 2 |
| Sagas with compensations | An undo for each step | By sampling; "undone" is a business rule | Writes the undo and the fault tests; cannot decide what a refund means | 1 |
| Transparent distributed objects | Meaning of half-failure | No | Rewriting is free, the question stays | 0 |
| A new language for distribution (Bloom) | Learning, porting, libraries | Yes, inside the language | Ports are cheap, but agents have few examples and the port itself needs checking | 2 |
| Self-managing operations | Policy, blame for bad actions | Only afterwards | Better diagnosis; limits on action still set by people | 1 |

## What agents themselves need from primitives

- **Safe to repeat by default.** Agents retry. In the Limbo study they reported success in 90% of the episodes in which they had duplicated an effect. The fix was in the interface, not the model.
- **Isolation for long think-then-write work.** Agents read, think for minutes, then write. One [2026 paper](https://arxiv.org/abs/2606.17182) reproduces a silent lost update in a widely used agent application. Merging text without conflict is not enough: [CodeCRDT](https://arxiv.org/abs/2510.18893) converged every time, yet a small manual check suggests 5–10% conflicts in meaning.
- **Rules that live in the code, not in memory.** The next agent does not know last week's reason. In [SlopCodeBench](https://arxiv.org/abs/2603.24755) structure eroded in 77% of runs as agents extended their own code. A type error or a failing model check carries the reason forward; a comment may not.
- **Refusal by construction.** With review as the bottleneck, "this does not compile" is worth more than "please check this". The runtime's merges without `set` are this kind of rail. `peek` inside a merge is the gap that remains.
- **Statements agents cannot weaken.** Keep invariants, oracles and proof statements where the agent that writes the code cannot edit them.

## What this project should do next

1. **Primitive: "sequential class in, elastic object out."** Input: a plain class and its invariants, under a page. The agent proposes fields and method classes. The classifier, a sequential model and the stress harness reject. Build the judge first.
2. **Experiment: is the guard rail worth it?** Ten small objects with hidden oracles. Three arms: agent alone on a plain key-value store; agent with this runtime; agent with runtime and classifier feedback. Count rule violations that reach the hidden oracle, and rounds needed. *Stop if* the runtime arm is not clearly better than the plain one: then "agents make this usable" is false here.
3. **Proof trial, one week.** Model borrow, return and handoff. Ask an agent plus a checker for an inductive rule that every unit is in one place. Replay simulator runs against the model. Success is a rule for any number of copies, or a new defect.
4. **Deploy test.** Run mixed code versions across copies with a two-way translation between them.
5. **Read closely:** the CCF paper (method to copy), Katara (closest ancestor), Limbo (interface lessons), DistOptimize.

## What I could not verify

- **Depth of reading.** For papers I read the abstract and searched the text for the passages used here. They are marked `abstract`; only short pages are marked `full`.
- **Preprints.** Most 2026 results are not peer reviewed, use different tasks and models, and cannot be compared with each other. Several come from the authors of the tool.
- **Why things were not adopted.** I found no author statement for Coign, Schism, PRISM, NoisePage or Klotho. For J-Orchestra the reason is my inference. Klotho gives none.
- **Blocked sources.** I could not open the full High Performance Fortran retrospective, Iivari's study of unused CASE tools, the New Jersey hearing on its 4GL system, or the AWS formal-methods evaluation. Model-driven engineering has no entry, because I could not open its main industry studies.
- **Second-hand.** Addistant, Pangaea, JavaParty and cJVM come from a rival team's survey. The review-time, 1Password and Perplexity items come from summaries.
- **Start years** for CASE tools, 4GLs, parallelisation, JavaParty and invariant tools are approximate.
