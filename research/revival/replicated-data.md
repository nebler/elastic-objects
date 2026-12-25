# Replicated data, weak and mixed consistency, sync engines

Survey date: 25 December 2026. The 30 entries with their sources are in [replicated-data.jsonl](replicated-data.jsonl). Escrow, bounded counters, Indigo, Anna and CALM are covered in [prior-art.md](../prior-art.md) and [tails-and-ownership.md](../tails-and-ownership.md), so they are left out here.

**In short.** The claim holds for one part of this area: ideas that needed someone to write rules, guards, repair code or proofs for each application. It does not hold for the part that failed on delay, operations or lack of demand. Even where the work is now cheap, one input stays with people: which rules the application must keep.

## Worth a second look

### 1. Derive the coordination from the object and its rules (Hamsaz, 2019)

Give a solver an ordinary object and its invariants. It returns the pairs of methods that conflict, and a protocol coordinates only those pairs. For objects such as a bank account or an auction the analysis took about two seconds.

- **Why it was not taken up:** I found no use outside research. The user had to write the object a second time, in the solver's language. That is my reading of the paper, not a statement by its authors.
- **Why now:** an agent can write that second version from the TypeScript, redo it after each change, and test the two against each other.
- **What still goes wrong:** a rule nobody stated is not protected. Translations go wrong too: in one large benchmark, 9% of the specifications in successful tasks were too weak and another 15% were poorly translated.

### 2. A middle class of method: answer now, settle later (Bayou, 1995; Gallifrey, 2019)

In Bayou each write carries a check and a repair program. The nearest replica answers at once, marked as tentative. A primary fixes the order later, and the repair runs if the check fails. Gallifrey adds the useful API rule: the caller must supply a handler for the case that the answer is withdrawn.

- **Why it was not taken up:** each write needed its own code. Dynamo's authors wrote in 2007 that some developers did not want to write conflict resolution.
- **Why now:** agents can write these pairs, and generate the conflicting histories that test them. CoAgent (2026) shows a relative of the idea working: a deterministic runtime finds the conflict and a model repairs it. It matched serial results on three workloads. The cheapest model failed in 34% of repairs.
- **What has not changed:** somebody has already seen the tentative answer. This suits a draft order. It does not suit the last ticket.

### 3. Guards between "local" and "ask the leader" (Carol, 2019)

An operation states how its view may differ from the others while it runs, such as "the true balance is at least what I see". Only the effects that could break this are held back. Earlier systems, RedBlue and Quelea, needed labels chosen with a view of all operations at once. A guard belongs to one operation, so adding a method does not make the old ones wrong.

- **Why it was not taken up:** it was a prototype in a Haskell DSL with refinement types.
- **Why now:** a guard could be a plain argument in TypeScript, proposed by an agent and attacked by a test. A guard that is too weak would still compile.

### 4. Proofs for the merge functions (VeriFx, Neem, Sal)

This has the best evidence that the cost has fallen. VeriFx verified 34 of 35 replicated types within seconds. In Sal (2026), automation and a solver closed all but nine of 311 goals, and the authors use an AI prover for the rest. The proofs cover one data type in isolation. They do not cover the protocol, the storage, or the choice of the wrong type.

### A warning: geo-distributed Orleans (2017)

This is the closest shipped relative of an elastic object: one logical actor, cached state in several regions, and strong or weak calls. It shipped in a popular framework and was removed in 2020. The release notes say it had to go to make another part pluggable, and that the team intended to bring it back. I found no sign that it returned. Agents would not have changed that. The question to answer is who used it.

## Why things here failed or were not adopted

| Cause | Examples | Do agents change it? |
|---|---|---|
| The developer had to write rules, labels, merges or contracts | Bayou, RedBlue, Quelea, TARDiS, IPA, MixT, CouchDB conflicts | Partly. The writing is cheap. Stating the right rule and reviewing it is not |
| Proofs or formal models were for experts | Hamsaz, Katara, hand-proved CRDTs | Yes, mostly, for small and closed problems |
| It needed a new language | Carol, Gallifrey, Lasp | Partly. The ideas fit in a library |
| The benefit was too small to notice | Causal stores at Facebook: 0.0004% of reads of vertices would differ in a linearizable system | No |
| Too many moving parts in production | Dynamo inside Amazon, the first ElectricSQL | No. Cheap code can make it worse |
| The company or host product ended | Riak, Realm Sync, TouchDevelop | No |
| A technical limit that has moved | Text CRDTs: a merge that took an hour with operational transformation takes 24 ms with Eg-walker | No. Better algorithms moved it |

Three patterns run through this.

**Conflicts between people were rare, so handling them was not worth code.** Amazon saw a single version in 99.94% of cart requests. Ficus counted 489 update conflicts in fourteen million file updates. Agents may change this more than they change the cost of code, because they read widely and write at the same time. In one CoAgent test 44% of uncoordinated runs ended wrong. That is new demand, and the evidence so far is a few recent preprints.

**Products that won asked nothing of the developer.** Firestore uses last write wins, and its transactions fail offline. ElectricSQL gave up final local writes for a read-only sync service, because it "often picked the more complex solution". Its successor's client had 2.2 million npm downloads in one week, which includes automated installs.

**A central server removed most of the need.** Figma, ProseMirror-style editors and Zero let one server decide and let the client guess. An elastic object has a leader, so this option is open to it as well.

## What this project should do next

1. **Experiment: a conflict matrix for the two example objects (first choice).** Have an agent encode `TicketSale` and `SwarmBoard` with their rules for an SMT solver. Compute which method pairs conflict. Compare with the declared classes and with what `explore` finds. `explore` can only find counterexamples; this can prove a model safe. Plant five wrong classes and count how many each method catches. Stop if the model and the TypeScript cannot be kept in step by differential tests.
2. **Measurement: how often do copies really conflict?** For each atlas workload, count the exclusive calls that touch a field another copy changed within one gossip interval. If few do, a `tentative` class would rarely have to withdraw an answer. If many do, drop idea 2.
3. **Prototype, only if step 2 is favourable: a `tentative` method class.** It runs at the copy, is replayed at the leader with its check, and will not compile without a withdrawal handler. Report the time to the first answer, the time to the final one, and the share of answers withdrawn. It must never touch a `quantity` without real units.
4. **Small addition: `bounds()` on quantities and counters.** IPA (2016) returns an interval that contains the true value instead of a number that may be old. Escrow already tracks much of what is needed.
5. **Baseline: the PNUTS rule for moving the leader.** It moves to the region that sent most of the last three writes. If this ties with the current policy, use it.
6. **Proof: the joins in `fields.ts`.** Prove the three laws for `each` and `table` in Lean or VeriFx, and compare model and code on random states.

Read closely, in this order: Carol (ICFP 2019), Hamsaz (POPL 2019), the Geo paper on Orleans (OOPSLA 2017), and "Challenges to Adopting Stronger Consistency at Scale" (HotOS 2015).

## What I could not verify

- **Depth of reading.** I opened the full text of most papers but read the abstract and selected passages. Those are marked `abstract`. `full` marks short pages and a few short papers. I checked every quote by script against the downloaded text.
- **"Never adopted" is an absence of evidence.** I found no production use of Bayou's merge procedures, TARDiS, RedBlue, Quelea, IPA, MixT, Carol or Hamsaz. For most of them the authors have not said why, so the stated reason is my inference.
- **Reasons that are not public, or that I did not find:** why MongoDB ended Device Sync, how PNUTS ended, how much conflict documents hurt Lotus Notes, and who used multi-region Orleans.
- **Sources I could not open:** the 2002 Coda retrospective, the full text of the Coda resolver paper, the 1994 Ficus resolver paper, and the paper on conflict-free replicated relations. The last has no entry for that reason. Locus and Eiger have no detailed treatment either.
- **The evidence on agents is young.** CoAgent, Sal and the verification benchmark are preprints or workshop papers, measured by their authors. I found no study that measures agents writing merge or repair code for replicated objects. That gap is what steps 1 and 3 would fill.
