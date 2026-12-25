# Mobile code, migration, shared memory, tuple spaces and placement

This survey covers ideas that move a computation, move its state, or make many machines look like one. The 30 entries and their sources are in [mobility.jsonl](mobility.jsonl). `research/prior-art.md` and `research/tails-and-ownership.md` already cover Orleans, Unison, sandbox snapshots and most placement systems, so they are not repeated here.

**Short answer.** Most of this area did not fail for lack of programmers. It failed because a remote call was good enough. Agents do not change that. Two things did change. Agents can now write the labels, ports and one-off programs that people would not write. And agents have become the thing that gets copied, moved and restored, which breaks assumptions that every service makes about its callers.

## Five ideas worth a second look

**1. Permits, for callers that can be forked.** In 1994 every Telescript program carried a permit: a cap on its age, size and compute, and the right to create others or not. The language died with its company. I found no complaint about the permit itself.
The need is back in a sharper form. A sandbox can now be saved and restored in milliseconds, and the copy holds the same claim, key and budget as the original. The ACRFence authors surveyed twelve agent frameworks. None enforced exactly-once effects at the tool boundary. In their test, all ten restores committed twice, because the model wrote a new request id after the restore. An idempotency key does not catch that.
This project assumes that a token is in one place. A forked caller breaks the assumption from outside the object. Splitting a permit between children is the same operation as splitting stock between copies.

**2. Orca's shared objects (1988 to 1998).** This is the closest ancestor of elastic objects that I found, and `prior-art.md` does not mention it. Data is shared only through typed objects with declared operations. The runtime keeps one copy or copies the object everywhere, by its ratio of reads to writes. Most programs came within 1 percent of the speedup that a programmer reached by hand. It needed its own language. That limit is gone: typed methods in an ordinary language are enough. The cost of ordering writes across regions is not gone.

**3. Remote evaluation (1990).** The caller sends a small program to the data and gets back only the answer. People rarely wrote a new program for one request. Agents do so all day, and Cloudflare and Anthropic now recommend the idea for tool calls. An object with typed methods is a good place to run such a program: a read cannot change anything, so it may run at any copy. This is the only entry I score 3 for what agents unlock. Wrong or endless programs remain a risk, so hard limits are needed.

**4. FT-Linda's atomic step (1995).** Workers that share a bag of tasks lose a task when they crash. FT-Linda lets a worker leave an "in progress" mark as it takes a task, and deposit a result and all new subtasks in one step. Agents already share work through files and lock notes in a repository. The swarm example here has the claim, the lease and the fence. It cannot add subtasks when a task finishes.

**5. Labels and grouping, written by agents.** Munin (1990) asked the programmer to label each shared variable, and picked a protocol to match. Akkio (2018) asked each application to group the data that is used together. Both are chores that an agent can do from code and traces, and redo when the code changes. The condition is that a wrong label may cost speed and never correctness.

## The pattern

**The winners had a narrow interface and asked for no change.** Process migration touched almost every part of the kernel and never spread. Virtual machine migration did the same job one layer lower, and Google ran over a million moves a month. Far memory shows it again: the hidden version runs across Google's fleet, and I found no production use of the version that needs changed code.

**Most losers had no buyer.** The 2000 survey of process migration says that users did not need it. Johansen says the same of mobile agents, after more than a hundred systems. Satyanarayanan says it of small edge data centres. The founders of active networks say that money, not programmability, drove the industry. This is the warning that fits elastic objects best.

**Some limits are physical, and stay.** Fast networks helped shared memory inside a data centre. They did nothing between regions. LIME's authors found that a reaction across all hosts needs a distributed transaction for each operation. Edge functions moved the code to the user, left the data behind, and paid for several long trips instead of one. Vercel now recommends moving off its edge runtime.

**Trust got worse.** Vigna's 2004 list says that a visiting program cannot keep secrets from its host. That still holds. A program that can be talked into things adds a new problem.

**What agents remove** is the cost of labels, ports, test tools and one-off programs. I name that as the main blocker in 8 of the 30 entries: Munin, Orca, Emerald, remote evaluation, Akkio's grouping, AIFM, the Chapel family and fork-aware services.

## What a coding agent needs here

An agent is a long-running program with state: a conversation, a workspace, running processes, claims and credentials. The recent work suggests five needs.

- **Move between turns.** The agent is then waiting for the model or the user, and little is in flight.
- **Save only when something changed.** Crab reports that over three quarters of turns leave nothing that recovery needs.
- **One owner, with a number that rises on each move.** One [agent's documentation](https://www.greptile.com/grepository/1jehuang/jcode/docs/cloud-session-handoff-and-git-synchronization) describes this already, so that the old machine cannot write over the new one.
- **Credentials that do not travel in the snapshot.**
- **Services that know about branches.** This is the open gap.

Faster copying alone is not the answer. In one preprint, plain retries solved 17 of 25 hard tasks and search over snapshots solved 6. The hard part is choosing which state to return to.

## What to do next

**Run first: forked callers in the simulator.** Take `examples/agent-swarm/`. At random points, fork an agent or roll it back. I read `swarm-board.ts` and did not run it, but I expect three faults:

- Both branches hold the same fence. The first `complete` wins, and the second is told that it was accepted, though it did other work.
- Both branches report token totals under one name. The larger total is kept, so spending is undercounted.
- An agent rolled back past `reserve` forgets the cents that it holds, and they are stranded.

**Then prototype a permit handle.** The board issues it. It holds cents, an expiry, a branch number and a right to spawn. `split` moves cents to a child in one exclusive step. To catch a fork that nobody announced, each reply could carry a new number that the next call must present. The same number with the same arguments is a retry. The same number with other arguments is a second branch. This check is my own suggestion and is untested. It makes every guarded call exclusive, so it costs a trip to the leader.

It needs only one plain Durable Object. Copies would help only if the callers are spread out and the budget is plentiful, and `plan/benchmark.md` already found a central check better for metering model calls. Treat it as a neighbouring primitive, and do not count it as a case for elastic copies.

**Two smaller experiments.**

- Replay the existing workloads with Orca's rule beside the adaptive policy. If the simple rule ties, use it.
- Take a workload where elastic objects lose. Let an agent propose a finer split of the state, and see whether plain objects near their callers then win.

**Read closely.** Bal and others, "Performance Evaluation of the Orca Shared-Object System" (1998). The ACRFence preprint (2026). The last sections of the Emerald history (2007), where the authors argue that replication belongs inside the object.

## What I could not verify

- **Papers I could not open in full:** Munin, TreadMarks, Stamos's thesis, the CXL criticism, Google's migration paper, and two reports on Telescript. Long papers that I read in part are marked `abstract`.
- **Wrong labels in Munin.** I do not know what a wrong label did there. That matters for idea 5.
- **Why Telescript ended.** I have the insiders' short account only. They call it "the story" and promise more.
- **Why Linda and FT-Linda were not taken up.** The sources disagree or do not say.
- **"I found no production use"** for AIFM, Orca and cloudlets means that I did not find any. It is not proof.
- **The 2026 agent papers** are mostly preprints, and the numbers are the authors' own.
- **The IETF budget draft.** I searched it for ways to divide a budget between children and found none. I did not read it whole.
- **The three faults in the swarm example** come from reading the code.
