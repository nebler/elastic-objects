# Languages and program analysis for distribution

Survey date: 25 December 2026. The 28 entries with their sources are in [languages.jsonl](languages.jsonl). Koka, Blood, CALM, Indigo and escrow are covered in [prior-art.md](../prior-art.md) and [tails-and-ownership.md](../tails-and-ownership.md), so they are left out here.

**In short.** Do not build a new language. Take the checks from these languages and put them in the TypeScript library. The claim that agents make old ideas cheap holds for annotations, translations into logic, and proofs. It does not hold for new languages, which agents may make harder to adopt. In every case one input stays with people: which rule the system must keep.

## Worth a second look

### 1. The compiler writes the obligation, the author only discharges it (Hydro, now)

Hydro is a Rust framework from Berkeley and AWS. If a result could depend on message order or duplicates, the code does not compile. The author must then prove that order does not matter, or mark the spot with `nondet!` and a reason. With its Verus proofs, the tool generates the statement to prove, so the author "cannot get it wrong or weaken it".

One detail matters for us. Hydro also asks whether a **returned value** shows the order of arrival. A rate limiter always uses up the same budget, but which caller gets through depends on order, so Hydro rejects that proof.

- **Why now:** an agent does not mind a strict compiler, and can write the proof hints. By a second-hand report, the Hydro team relies on these checks because people cannot review agent code fast enough.
- **What still goes wrong:** `manual_proof!` takes a sentence that nobody checks. An agent can write a false one.

### 2. Derive which methods need order (Hamsaz, 2019)

Give a solver an ordinary object and its rules. It returns the pairs of methods that conflict, and only those are ordered. Analysis took between 1.4 and 54 seconds on the objects in the paper. We ask the author for one of three classes instead, and an exclusive method without a key waits for all others.

- **Why now:** an agent can write the logic version from the TypeScript and redo it after each change.
- **What still goes wrong:** the solver cannot know a rule that nobody stated, or notice that the translation is wrong. I also found no escrow in the paper: a withdrawal simply conflicts with itself. That part is ours.

### 3. Infer the class (Orca, 1992)

Orca's compiler read each operation and worked out whether it changes the object. Its runtime counted reads and writes, and added or removed copies. That is our "central until hot" idea, 34 years earlier. Orca could do this because the language had no pointers. Our handles restrict access in a similar way.

- **Why now:** this needs no agent. Handles are enough to infer "read", and to notice when a declared class is stricter than the handles require.
- **What still goes wrong:** whether a merge may *decide* from an old value depends on intent. No inference settles that.

### 4. Staleness that follows the value (IPA, MixT, ConSysT, 2016–2020)

These type systems stop a weakly consistent value from influencing a strongly consistent one, even after several steps. Our types stop at the object's edge: a caller can `peek`, then pass the result to an exclusive method.

- **Why now:** the cost was labels on existing code, and an agent can add labels and repair what the checker rejects.
- **What still goes wrong:** an agent can also silence the checker with a cast. Each cast needs a review.

### 5. Models and proofs beside the code (P, Verdi)

P is the one language here with wide use at a large company, and nobody has to write the product in it. Proofs have become much cheaper:

| Work | Effort | Who supplied the invariants |
|---|---|---|
| Raft in Verdi, 2016 | 50,000 lines of proof; the methods took about 18 months to develop | People |
| Abstract Raft in TLA+, 2026 | About 4 hours with Claude, 12 theorems | People, from earlier research |
| Raft at Canonical, 2026 | 28,000 lines with agents; time not given | Most needed "significant guidance" |

These are the authors' own reports, on different versions of the problem.

- **What still goes wrong:** a 2017 study of three verified systems found 16 bugs, none in the proved protocols. They were in specifications, tools, and the edges to unproved code. A 2026 workshop paper (abstract only) measured how often a proof checker can be fooled, and reports up to 39% on one benchmark.

## Why languages for distribution rarely get users

**People choose libraries, not semantics.** A large survey of developers (Meyerovich and Rabkin, 2013) found that built-in language features have only secondary importance in adoption. Open-source libraries, existing code and experience count for more. Only 36% of professionals said they see the value of static types.

**What survived lives inside a language people already use.** Bloom became Hydro, a Rust library. Durable Functions put replay into C#; about 6% of Azure function apps used it by 2022. The tierless idea of Links and Ur/Web went mainstream as a one-line marker in JavaScript. Apple's distributed actors do well as a language feature, by their designer's account, while the cluster library built on them does not.

**Each group failed for its own reason:**

| Cause | Examples | Has it changed? |
|---|---|---|
| Labels, specifications or proofs by hand | Blazes, Hamsaz, consistency types, Verdi | Yes, for the labour. No, for choosing the rule |
| No libraries, no community, funding ended | Oz, Lasp, Chapel, Mace | Little. An agent can port a library but cannot supply users |
| No business | Dark, Wing | No. Agents hurt Dark, by its founder's account |
| Remote cannot look local: speed and failure | Emerald, distributed Oz | No |
| All parts must use the same tool | Session types, early choreographies | Partly. Newer work connects to existing endpoints |

**Little here died of slow hardware.** Orca's network took about a millisecond per message, and a local network is far faster now. Distance between regions has not shrunk, and that is our case.

**Agents may widen the gap for new languages.** One 2026 study found clearly higher success on mainstream languages and frameworks. Another tested Cangjie, a young language: over four fifths of failed samples contained foreign syntax. A reference of about 2,100 tokens gave the best value, so a small API with a short guide suffers less than a language does.

**Checkers are accepted when they never cry wolf.** The first type system for Erlang covered part of the language and was not used. Dialyzer took programs as they were, reported only certain errors, and came into regular use.

**One warning from Emerald.** A student forgot one keyword. The program was still correct, and more than a thousand times too slow. Hiding distance also hides its cost.

## What this project should do next

1. **Prototype: a reason and a test hook on `peek` in a merge.** If a peeked value affects what a merge writes or returns, require a named reason, like `nondet!`. Let the simulator choose how old that value is. *Drop it if* authors, human or agent, write empty reasons in most cases.
2. **Experiment: needless `exclusive`.** Write down the rules of the example objects. `explore` already runs pairs of methods on two copies; use it to build a Hamsaz-style table of conflicting pairs, and compare that with our labels. *Success:* at least one method that can safely be split, keyed or weakened. *Stop if* every label is already right on all example objects.
3. **Experiment: agents against the checks.** Have agents write the same ten objects with types only, with types and `classify`, and with neither. Count wrong classes that pass. This tests the project's main claim about agents, and I found no published result on it.
4. **Small prototype: `Stale<T>` at the caller.** An exclusive method refuses such a value unless it is unwrapped. Count the unwraps in the examples. If nearly every call needs one, the type is noise.
5. **Test progress, not only safety.** Mace's checker looked for both. `PLAN.md` says that liveness has not been checked at all.

Read closely: the Hydro pages on [proof obligations](https://hydro.run/docs/hydro/reference/correctness/proof-obligations) and [Verus](https://hydro.run/docs/hydro/reference/correctness/verus), the analysis section of [Hamsaz](https://mohsenlesani.github.io/companion/popl19/POPL19.pdf), and the retrospective part of the [Emerald history](http://www.emeraldprogramminglanguage.org/authorsVersion.pdf). Emerald's authors suggest hiding replication inside the object, which is this project's design.

## What I could not verify

- **Why Orca, Argus, Mace and Jif/split ended.** I found no statement by their authors. The reasons in those entries are my inference.
- **"Never adopted"** means that I found no use. It does not prove that there was none.
- **Pages that refused to open:** the ACM article on formal methods at AWS, The New Stack on Hydro (I read a summary), the 1998 evaluation of Orca, and Navarro and Rybalchenko on the semantics of P2.
- **Self-reported numbers:** Unison's 1,300 authors, P's list of AWS teams, and the hours in the proof reports.
- **Classification by agents.** I found no paper that measures how well a model picks a consistency class from application code.
- **Not covered, or too thin for an entry:** SR, Obliq, Jolie, Ballerina, Eve and Koka for distribution. Linda belongs to another survey.
- **"Full" in the sources** means that I had the full text and read the parts I used, not every page.
