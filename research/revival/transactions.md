# Transactions, deterministic databases and sagas: what deserves a second look

29 entries are in [transactions.jsonl](transactions.jsonl). None got the top score for `agent_unlock`. I found no measurement of agents doing this kind of work well, only good reasons why the work was too tedious for people.

## Ideas most worth a second look

**1. Invariant checks with a prover, and segments (Lucy, 2018; Servois, 2018).** Lucy decides whether copies can run a set of transactions apart without breaking a stated rule. When it is unsure, it asks a person whether a state can really occur. Servois computes the exact condition under which two calls commute.
- *Why it stopped:* both need each method as a logical specification, and Lucy needs a person in the loop. Its authors call hand-written proofs "unreasonable to expect from programmers".
- *Why now:* an agent can write the specification and answer the questions, and a solver judges the result. This project's methods are short, synchronous and use a few known field types, so they fit well.
- *What still goes wrong:* a rule nobody wrote down stays invisible. A specification that differs from the code proves the wrong thing.

**2. Promises (2007).** A service guarantees a condition for a limited time: "at least $500", or "one room with a view". It then refuses any operation that would break it. Several conditions can be granted together or not at all.
- *Why it stopped:* I found a proof-of-concept prototype and no product. The authors left the frameworks for later. The reason is not documented.
- *Why now:* the counting case is common and hand-written. The harder cases (any one of these rows, or upgrade my hold in one step) are what an agent can write and test per resource type.
- *What still goes wrong:* a client that holds and never returns. Expiry is a business decision, not a technical one.

**3. Transactions over several objects, built from holds (try-confirm-cancel, Orleans, 2007–2024).** Our own limit test found that a transfer between two objects shows its half-done state nearly every time, and that hiding it needs a transaction the runtime lacks. A hold that can be confirmed or cancelled is already most of one.
- *What Orleans learned in production:* textbook two-phase commit on cloud storage gives about 25 transactions per second on hot data. Users refused any extra component to deploy. A rehearsal run finds the touched actors first, so locks can be taken in order and deadlocks avoided.
- *Why now:* three operations in place of one, each safe to repeat, in every awkward order. That is work an agent can do and a simulator can check.

**4. Undo declared once, run by fixed code (sagas, 1987; agent papers, 2025–2026).** In 1987 the saga paper already said what fails: a compensation with a bug leaves the system stuck, and some actions have no inverse.
- *Why now:* agents both need undo and can write it. The early evidence is clear on the division of labour. In UndoBench, success fell from 83.54% on normal runs to 46.72% recovery after a lost reply, and naive retries duplicated the effect in 53.33% of trials. RAC, which undoes with fixed code and declared pairs, reports 1.5 to 8 times better latency and token use than recovery planned by a model. Both are the authors' own tests.
- *The lesson:* let the agent write the inverse at build time. Do not let it improvise the recovery at run time.

**5. Oracle's lock-free reservations (2023).** This one is not a revival. It is escrow, 37 years after O'Neil's paper, as a keyword on a column. It also compensates by itself when a saga is cancelled. It is the baseline to beat for one hot counter in one region, and the automatic undo is worth copying.

## Why things here failed or were not taken up

**The caller had to say too much in advance.** Calvin needs the touched rows. Transaction chopping needs every transaction in the application. H-Store needs all logic as procedures. Lynx found few chances to cut without extra annotations. Andrew Pavlo asked 50 database administrators in 2017 and concluded that research assuming stored procedures is "essentially irrelevant" to real systems. One objection was not wanting developers to update procedures too often. This is the human cost that agents plausibly reduce. The versioning and deployment part of it remains.

**People did not choose weaker guarantees knowingly. They skipped the question.** In 67 Rails applications, checks in code were over 37 times more common than transactions. Of 91 hand-made transactions in a later study, 53 had correctness problems. Today's models learned from such code. I found no study of how often they repeat the mistake.

**A participant must not hold others hostage.** Two-phase commit between independent services retreated because a failed coordinator leaves everyone waiting with locks held. Helland, once an advocate, wrote that such projects "founder because the performance costs and fragility make them impractical". Agents change nothing here. A held share blocks only the units it covers, which is the real advantage of escrow.

**Boundaries the developer must choose get removed.** Megastore made developers split data into entity groups with a few writes per second each. Google later moved Datastore off it, to a system on Spanner, and called Megastore legacy. An elastic object is also a boundary chosen early. Spanner's bet, keeping the familiar model and fixing hot spots later, won.

**General models lost to scripts.** The advanced transaction models of the 1990s were judged a poor basis for workflows, because real processes cross many systems and people. Do not invent another general model.

**Hardware limits that did move.** FaRM needed direct memory access between machines. About 70% of Azure's traffic used it by early 2023. That helps a central store inside one region, so it weakens our case there. It does nothing between regions.

**New protocols are easy to get wrong.** TAPIR's claim of strict serializability stood for years until another group showed counterexamples. That supports the decision to hold back the failover patch.

## What to do next

1. **Experiment: a prover behind `classify` (about ten methods).** Specify `quantity`, `counter`, `register` and `table` once, by hand. Let an agent translate the methods of the two example objects. Compare the computed conditions with the hand-chosen classes, and count the exclusive calls that could have run at a copy.
   *Stop if* few exclusive calls turn out to be avoidable, or if the loop accepts any of five planted false rules.
2. **Prototype: holds as a transaction participant.** Two objects, stock and budget, with try, confirm and cancel. The coordinator is a third object, so nothing extra is deployed. Crash it at every step in the simulator, and model-check confirm racing with expiry.
   *Compare with* one Postgres transaction in one region. If that is as fast for the callers, say so.
3. **Small feature: automatic undo for `quantity`.** Record takes under a flow id and give them back when the flow is cancelled. Keep the rule that only the leader returns units, once.
4. **Tool: find the hand-written checks.** Scan a web application for check-then-write code, classify each site as merge, quantity or exclusive, and produce a failing concurrent test. Try three open-source applications. This may be useful to more people than the runtime.
5. **Read closely:** Eldeeb et al., *Cloud Actor-Oriented Database Transactions in Orleans* (sections 3, 6, 7); Whittaker and Hellerstein, *Interactive Checks for Coordination Avoidance*; Greenfield et al., *Isolation Support for Service-based Applications*.

I would start with 1. It is cheap, it tests the claim about agents directly, and a negative result is also useful.

## What I could not verify

- **Depth of reading.** I opened the full text of most papers but read abstracts and the passages I searched for, not whole papers. So nearly every source is marked `abstract`, even where a quote comes from the body. Every quote was matched by script against the fetched text.
- **Reasons for non-adoption** are mostly undocumented. Where an entry says "my inference" or "I found no product", that is all it means. This applies to Argus, Promises, Servois, Lucy, Salt, Doppel and Hyder.
- **Not opened:** the chopping papers of 1992 and 1995, the ConTract chapter, Weihl's 1988 paper, the Encina papers, and the paper on advanced transaction models by Alonso and colleagues. What I say about chopping comes from Lynx and ROCOCO. For the hand-made transactions study I read only the abstract, through a paper index.
- **Usage figures.** I found none for Orleans transactions, Oracle's reservations, Seata or WS-AtomicTransaction. Stars on a repository are not usage. I did not confirm that RAMP-TAO was deployed.
- **WS-AtomicTransaction as "failed"** is my judgement. Some application servers still document it.
- **Some dates** (XA, transaction chopping, WS-AtomicTransaction, FoundationDB, the 1990s models) are from background knowledge. Each entry says so.
- **Left out:** Thor, Avalon as a language, Janus and Detock. I did not find enough about their fate to write a good entry.
