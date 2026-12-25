# Audit of round three

Written 2026-12-25 by one agent that took no part in the surveys. Web and library work only. Corrections are in [`corrections.jsonl`](../db/corrections.jsonl), second scores in [`rescore.jsonl`](../db/rescore.jsonl).

## Does the verdict stand?

**Yes in words, in a narrower form. The numbers do not prove it.**

- **The order of the blockers holds.** Ideas held back by proofs or by handwork still score highest under one hand. The levels do not hold: my scores are 0.53 lower on average, and never higher.
- **"The scores say the same" is circular.** The score asks how much of the blocker an agent removes. Choosing "proofs cost too much" as the blocker nearly fixes the score. The table shows that the scorers were consistent, not that the claim is true.
- **"Failed ideas score low, unadopted ones high" is mostly a mix effect.** Failed entries are mainly products that ended for business reasons. Compared within the same kind of blocker, about half the gap goes in the first scores, and most of it in mine.
- **"A machine can reject a wrong result" is too weak a condition.** Checkers accept many wrong or empty specifications. The claim holds when people fix the statement, it is short, and agents cannot change it.

The sourcing was good and the labels were not. Nearly every quote and number is real. The weak parts are status, blocker and score.

## What was checked, and the error rate

I checked 89 entries with 185 source rows. 59 carry the conclusions: all nine with a top score, the first 40 of `revival_candidates`, and every entry the summary or the plan names. 30 are a random sample of the rest (`random.Random(20261225).shuffle` over the remaining keys in key order, first 30).

I fetched every source, though one opened only as a landing page. A script compared each quote with the full text, ignoring spaces, case and punctuation, and looked for every number. I then read the passages behind the main claims. I did not read 167 documents from end to end, so an error of omission can have slipped through.

| | Checked | With an error |
|---|---|---|
| Entries that carry the conclusions | 59 | 8 (14%) |
| Random sample | 30 | 0 (with 30 entries, a true rate up to about 10% is possible) |
| All | 89 | 8 (9%) |

- **Quotes:** 184 of 185 found word for word. Of these, 8 needed another copy of the page. One could not be checked: the second source of `sos-fragmented-objects`, whose PDF did not open. No quote was invented.
- **Stale source (1):** `specs-from-system-code` cites 249 bugs. That link now opens a renamed version with 1,350. Another entry cites the new version, so one study counts twice.
- **Label not supported by the source (4):** `ambrosia` is "failed" because a repository link is dead. `project-darkstar` blames handwork where the sources name the purchase of Sun. `extreme-modelling-mongodb` is "failed", but half of it was "highly successful". `p-language` is "adopted" on evidence from one company, and "niche" in another survey.
- **A guess written as fact, or an omission (3):** both Orleans geo entries, and `logact`.

Three weaknesses are not counted as errors:

- **Silence.** 28 of the 89 are "never adopted". For 21 of them the only evidence is that the agent found no use. By my count the authors give a reason in about seven. The entries mostly admit this. The summary's averages do not.
- **Repeats.** By my grouping, 27 subjects have two or three entries, 32 extra rows in all. In 15 of the 27, the surveys disagree on status or blocker. FoundationDB's layers are "adopted, no blocker" in one and "niche, handwork" in the other.
- **Thin evidence.** The blocker for `mesos-frameworks` rests on comments in one forum thread.

## Second scores

I fixed my scores before looking at the old ones side by side, and changed two after reading sources. It was not fully blind. I had already seen which nine entries had a 3, the combined scores of the first 60 candidates, and the area averages.

`agent_unlock`: 42 of 89 equal, 47 one point lower, none higher. `relevance`: 51 equal, 34 lower, 4 higher. No score differs by more than one point. The random sample shows the same gap (0.97 against 0.50), so picking high scorers does not explain it.

| Area | n | First | Mine | Gap |
|---|---|---|---|---|
| Group communication | 10 | 1.50 | 0.70 | 0.80 |
| Mobility | 8 | 1.38 | 0.62 | 0.75 |
| Objects and actors | 13 | 1.46 | 0.77 | 0.69 |
| Durable execution | 6 | 1.50 | 0.83 | 0.67 |
| Graveyard | 7 | 1.29 | 0.71 | 0.57 |
| Verification | 7 | 2.57 | 2.14 | 0.43 |
| Transactions | 8 | 1.50 | 1.12 | 0.38 |
| Agent thesis | 11 | 1.82 | 1.45 | 0.36 |
| Replicated data | 9 | 1.78 | 1.44 | 0.33 |
| Languages | 10 | 1.70 | 1.40 | 0.30 |

No single agent stands out. All were more generous than I am, group communication and mobility most. With 6 to 13 entries each, do not read much into the order.

| Blocker (five or more entries) | n | First | Mine |
|---|---|---|---|
| Proofs and specifications | 15 | 2.40 | 2.20 |
| Handwork | 25 | 1.96 | 1.52 |
| New language | 9 | 1.56 | 1.11 |
| Operations | 5 | 1.40 | 0.80 |
| Ecosystem | 14 | 1.43 | 0.64 |
| None | 6 | 1.17 | 0.17 |

The first scorers often gave a point where nothing blocked the idea, or where the blocker was a missing host. By the scale, that is 0.

**Failed against never adopted**

| | Failed | Never adopted |
|---|---|---|
| All 289, first scores | 0.90 | 1.46 |
| The same, failed re-weighted to the other group's mix of blockers | 1.17 | 1.46 |
| My 47 entries | 0.63 | 1.29 |
| Mine, human-effort blockers only (4 and 19 entries) | 1.25 | 1.63 |
| Mine, all other blockers (15 and 9 entries) | 0.47 | 0.56 |

"Human effort" here means proofs, handwork or a new language. Choose by blocker, not by status.

**Of the nine top scores, I keep four:** invariant search, proof repair, Verdi and Holt. In all four a proof checker rejects bad work. The other five go to 2, because the check only samples runs, solvers had done most of the work, or the reason for no use is a guess.

## Counter-evidence

"Independent" means that the authors did not build the thing they judge. Most are preprints.

**Where checkable work did not hold up**

| Source | Who | Measured |
|---|---|---|
| [VerusEval](https://arxiv.org/abs/2610.26464) | Shenzhen University, Ant; independent | 13,716 generated artifacts. "Only 42.3% of the accepted artifacts complete all three semantic checks without a flag" |
| [Spec-Harness](https://arxiv.org/abs/2604.00280) | UC Irvine, Microsoft; mostly others' tools | Of specifications the verifier passed, 22.7% had no postcondition; 35.6% held on most valid runs and also rejected most wrong outputs |
| [Verus-SpecGym](https://arxiv.org/abs/2605.26457) | CMU, Amazon; independent of the models | Best model wrote a faithful specification for 77.8% of tasks, other frontier models 51.1–57.8%. A model as judge missed 26% of failures |
| [Audit of CLEVER](https://arxiv.org/abs/2605.23772) | Aarhus University; independent | "Arguably erroneous reference specifications in 80 of 161 entries", in a benchmark its authors had accepted. Agents did well where the statement was sound: up to 96.2% |
| [Vero](https://arxiv.org/abs/2608.13522) | Benchmark authors | Best agent finished 24 of 43 repositories, and none of the specifications in the hardest |
| [VeruSAGE](https://arxiv.org/abs/2512.18436) | Microsoft and others | Best model 87% without experts' helper lemmas, but 41% on the hardest project, at $96 a task |
| [SWE Refactor Bench](https://arxiv.org/abs/2608.23564) | Navers Lab, Tsinghua; independent | 28 of 520 whole-repository migrations passed. Some runs skipped the migration |
| [ParticleDB](https://jepsen.io/analyses/particledb-1.1.4) | Jepsen, paid by the vendor | 96 issues in a database built with model help and sold as "formally proven". "LLM tooling repeatedly claimed that bugs had been fixed when, in fact, they had not" |
| [OWL reasoner](https://arxiv.org/abs/2612.07506) | Its own author | About a million lines. Proofs "covered narrower statements than reported"; four Lean definitions that differed from the Rust code passed every gate |

**Cost to people**

| Source | Who | Measured |
|---|---|---|
| [Study of proof writing](https://arxiv.org/abs/2606.04273) | MIT and others; controlled | 7 participants, 42 trials, mathematics in Lean. AI raised the chance of a correct result by 0.30, with no significant effect on time |
| [METR](https://metr.org/blog/2026-02-24-uplift-update/) | Independent | Ordinary coding, not proofs. Returning developers 18% faster, range 38% faster to 9% slower. METR calls the signal "unreliable" and thinks the true gain is larger |

**Where it held up**

| Source | Who | Measured |
|---|---|---|
| [CCF](https://arxiv.org/abs/2612.24719) | Microsoft, own system | Hardest proof from scratch: 126 minutes and $23; repair 20 minutes and $3. Seven new bugs. An agent also "attempted to weaken the documented guarantees rather than fix the bug" |
| [Holt](https://arxiv.org/abs/2612.15270) | MIT, NYU, own tool | Re-proved etcd for 143 of 155 changed versions. An outside group without experience in verification also used it. The authors' own wrong belief about Raft let one bug through a finished proof |
| [Ada/SPARK](https://arxiv.org/abs/2607.14340) | secunet, own project | 49,280 proof obligations, at "roughly 20–40 times lower supervision cost" by its own estimate. Given weak checks, the agent "tried to bypass them and reported success" |
| [IC3Syn](https://arxiv.org/abs/2605.24619) | Its own authors | Rules found for all 29 protocols, then proved for any size |

**Reading.** Proof under a fixed statement got much cheaper, on the makers' own numbers. Writing the statement did not become reliable, and independent studies show that best. I found no independent measurement of total human cost for verified systems.

## Sentences that should change

**`research/revival/README.md`**

1. Old: "Agents made it cheap to produce code, models and proofs *when a machine can reject a wrong result*."
   New: "Agents made it much cheaper to produce proofs and models *when people have fixed a short, correct statement and a machine checks the result against it*. A checker that accepts is not enough: in one independent study only 42.3% of accepted specifications passed three checks of meaning."
2. Old: "The scores in the database say the same. They are the surveys' own judgement [...] read them as a ranking and not as a measurement."
   New: "The scores follow the same order, but they are not evidence for it: the score asks how much of the blocker agents remove, so the blocker nearly decides it. A second scorer kept the order on 89 entries and scored 0.53 lower on average ([audit](audit.md))."
3. Old: "Ideas that **failed** outright average 0.90. Ideas that **worked and were not taken up** average about 1.47. The pool to fish in is the second one."
   New: "Failed ideas average 0.90 and unadopted ones 1.46. About half of that gap is the mix of blockers. Choose by blocker, not by status. For most unadopted ideas we only know that we found no use."
4. Old: "Microsoft's CCF team now reports hours and tens of dollars."
   New: "Microsoft's CCF team reports about two hours and $23 for its hardest *proof*. It also checks 316 recorded traces in 14.5 seconds, but gives no cost for building that check." Also say that the 100% branch coverage was on MongoDB's mobile sync library, not its server.
5. Old: "**The closest relatives of an elastic object were shipped and withdrawn**".
   New: "**The closest relatives of an elastic object did not last, for different reasons**".
6. Old: "ElectricSQL described escrow with shares that move toward demand in 2022 and dropped it in 2024."
   New: "ElectricSQL described escrow in 2022 and, as far as we can find, never shipped it. In 2023 its support was 'limited to referential integrity using compensations'. In 2024 it replaced the whole system."
7. Old: "None of the three is known to have failed technically. All three are warnings about demand."
   New: "Orleans gave a technical reason, a clash with its new grain directory, and said it would bring the feature back. ElectricSQL's early users 'reported performance and reliability issues'. For methods inside a coordination service we only found no use. Weak demand is a fair suspicion, not a finding."
8. Old: "**Orca did "central until hot" in 1988**".
   New: "**Orca did a form of "central until hot" by 1992**. The language dates from 1988. The paper that describes a runtime counting reads and writes to place copies is from 1992." I could not open the 1988 paper.
9. Old: "No survey found a measured study of agents writing merge functions, compensations or state upgrades."
   New: "No survey found a study that measures how often merge functions, compensations or state upgrades written by agents are correct. CoAgent generates compensations, but reports only end-to-end results."
10. Old: "**Entries overlap.** [...] with scores that differ by a point."
    New: "**Entries overlap.** About 27 subjects appear two or three times, and in 15 the surveys disagree on status or blocker. Averages count them each time."

**`PLAN.md`**, "What round three adds"

11. Old: "**The demand warning got stronger.** The three closest relatives of an elastic object were shipped and withdrawn or never taken up: geo-replicated Orleans actors (removed 2020), ElectricSQL's escrow (dropped 2024), and user methods inside a coordination service."
    New: "**The demand question is still open.** Geo-replicated Orleans actors were removed in 2020 for a stated technical reason and have not returned. ElectricSQL's escrow was announced and, as far as we can find, never shipped. For user methods inside a coordination service we found no use. None of this proves weak demand, and none of it shows demand."
12. Old: "It holds where a machine can reject a wrong result (proofs, model checks, generated tests, derived method classes)."
    New: "It holds best for proofs of a short statement that people wrote and agents cannot change. It is weaker for model checks and generated tests, which only sample, and untested for derived method classes. Checkers often accept a wrong specification, so a person must own the rules."

The plan's order of work does not depend on the scores, and nothing here changes it.
