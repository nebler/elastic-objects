# Durable execution, serverless state and orthogonal persistence

Survey of 2026-12-25. The 29 entries with sources are in `durable-execution.jsonl`. Temporal, Restate, Cloudflare Workflows and Golem as products are covered in `research/prior-art.md`, `landscape.md` and `positioning.md`; this goes wider.

**In one paragraph.** Keeping a program's state through a crash was solved many times. What kept coming back was the next problem: the code changes and the old state does not. That is the barrier named for persistent Java in 1999, for event sourcing in 2021 and for replayed workflows today. It is also the part that agents help with most, because it is recurring, dull work that can be tested against real old data. This project has the same gap: its runtime does not look inside a row, and tells authors to accept both shapes for ever.

## Worth a second look

**1. Upgrade functions for stored objects (Thor, 2003).** The author writes a function from the old form to the new one. The system runs it just before the object is next used. The MIT paper gives the conditions under which each function can be written and checked alone.
- *Why it stalled:* it lived in a research database. I found no author account of why it went no further.
- *What changed:* an agent can write a function for every changed type, run it over snapshots of real state, and search for a state where old and new code disagree. Google reports a related result for code, not for stored data: in one migration, 80% of the changes in the landed work were fully written by AI, and people still reviewed them ([paper](https://arxiv.org/pdf/2501.06972)).
- *What still goes wrong:* a function can have the right types and lose meaning. Nobody notices until an old object wakes up.

**2. Testing new code against recorded calls (AMBROSIA, 2019).** Record every call into an object. Before a deploy, run the new code over the recording and compare.
- *Why it stalled:* the paper names one large internal user. The project seems to have ended: the repository address printed in the paper returned 404.
- *What changed:* agents change code far more often, and need a check that is not a test they wrote themselves. They can also sort the differences into intended and not intended, which was the slow human part.
- *What still goes wrong:* recordings hold personal data, and a wanted change in behaviour also shows up as a difference.

**3. Labels for recovery, with a tool that attacks them (ExoFlow, 2023).** Each step is labelled: does it repeat exactly, can it be undone, must its output be saved. Good labels avoid needless saves. A wrong one loses data without a word.
- *What changed:* an agent can propose the labels, and a harness can crash each step to refute them. This is what `npm run classify` does for read, merge and exclusive.
- *What still goes wrong:* a test can refute a label but never prove it.

**4. Answering before the write is safe (optimistic logging, 1985; libDSE, 2024).** Services run ahead, track what depends on unsaved work, and hold back only what a user can see.
- *Why it stalled:* the 2002 survey of the field knew of no commercial use. It gives the difficulty of recovery code as perhaps the main reason.
- *What changed:* recovery code can now be written with a simulator, planted defects and a model checker, as this project does. The one-object form is already in use: Durable Objects hold outgoing messages until the write is done.
- *What still goes wrong:* one crash undoes work in other services. That is a trade-off and not a coding cost. Look at this only if real storage writes prove slow.

I would not revive the rest. Optane, whole-system persistence and Twizzler depend on hardware. Persistent languages failed on closed storage and weak queries, and agents do not change what a buyer trusts.

## Why things here failed or were not adopted

1. **Evolution, not crashes.** The PJama authors call system evolution "a major barrier". A study of 19 event-sourced systems puts it first of five problems. Temporal's documentation says that its built-in checks "are not a complete check" and asks for replay tests. *Agents help here.*
2. **Closed worlds.** Data that only one language can read was the reviewers' explanation for the persistent languages. Carey and DeWitt called those a commercial dead end in 1996. Motoko and IBM i work, each inside one vendor's or one chain's world. *Agents help little.*
3. **The outside does not roll back.** Drivers were the sore spot in EROS and CapROS. Outside state troubled PJama. In workflows it is the payment that happens twice. *Agents do not change this.* It needs a rule at every edge.
4. **The big platform lost to the small library.** Camelot gave way to RVM, and the DBOS operating system to a Postgres library. The same mechanism with a nicer surface also won: AWS now sends SWF users to Step Functions, because writing a decider by hand was hard.
5. **Nobody was left to maintain it.** Flink Stateful Functions, CapROS and Netherite ended for reasons of staff or product line. Agents can do version bumps. The Flink proposal points out that somebody must still judge whether the result is correct.

One limit really did move. Phoenix (2003) added about 4 ms to a request for a forced write on a 7200 rpm disk. Faster storage made that contract cheap enough to return as durable execution. That was hardware, not human effort.

## What to look at next

**Prototype: `upgrade` for the contents of a field.** This is the clearest gap. Today only top-level fields are added, removed or renamed safely, and `REVIEW.md` says that a changed nested shape without a raised version is not detected.
1. Store a fingerprint of each field's content type with the state. Refuse a new version whose shape differs and has no `upgrade`. Motoko does this check when a program is upgraded.
2. Let a field declare `upgrade(old)`, a pure function that runs when a node first adopts old state.
3. Replication adds a condition that Thor did not have. Upgrading and then joining must equal joining and then upgrading, whatever order messages arrive in. Let `explore` search for a counterexample.
4. Leave `quantity` out. Copies hold its units, and an upgrade must never make or lose one.

It succeeds if the search finds planted bad upgrades (a sum taken twice, a default that hides a newer value), and if the stress harness passes with old and new nodes running together.

**Experiment: replay a recording against changed code.** The core already takes its clock and random source from outside, and methods are synchronous. Record the calls of a simulated run, change one method, replay, and report the first answer or invariant that differs. Plant 20 changes, half harmless. Count what is caught, and how many harmless changes raise an alarm. If more than about a quarter of the harmless ones do, the tool will be ignored.

**Experiment, only after the real Cloudflare run:** if writes take much longer than the assumed 2 ms, let the leader commit queued exclusive calls together, as Netherite does.

**Read closely**, in this order:
- *Lazy Modular Upgrades in Persistent Object Stores* (Thor), sections 2 to 4.
- Halfmoon's proof of the least logging that exactly-once needs. A keyed merge here asks every copy and writes a row on each; it may show what can go.
- The Phoenix interaction contracts. They say what each pair of partners must log. This project has that table for calls into an object, and none for calls out of one.

## What I could not verify

- **Reasons for silence.** For Thor, Kitsune, Phoenix, Cloudburst, Crucial and VMware's replay feature I found no first-hand statement of why they were not taken up or were dropped. Reasons given there are marked as mine.
- **Event sourcing.** I found no sound count of teams that gave it up. The study asked teams that use it.
- **Persistent Java.** I read only the abstracts of its two retrospectives, and found no account of how the project ended.
- **ConTracts.** The ConTract model (Waechter and Reuter, 1992) looks like an early form of durable execution. Its publisher's page was down, so it has no entry.
- **Flink Stateful Functions.** I saw votes for the sunset, but no closing result. Sources disagree on its last release: the proposal says 3.3.0 in September 2023, the fork's author says 3.4.0 in October 2024.
- **Depth of reading.** `full` means that I opened the full text and read the passages I use, not that I read every page. Four Microsoft Research papers were unavailable at the source; two Phoenix papers and one on whole-system persistence come from a web archive, and AMBROSIA from the VLDB site.
- **Agents.** I found no measurement of agents writing state upgrades for live systems. The `agent_unlock` scores are judgement.
- **Not covered:** Grasshopper, Smalltalk images, Pocket, Shredder, Faasm and Inngest. I had no finding on them worth an entry.
