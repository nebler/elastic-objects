# Group communication, consensus, coordination services and shared logs

Survey of 2026-12-25. The 30 entries are in [group-communication.jsonl](group-communication.jsonl). This is web and library research. Nothing was run. Performance numbers are the authors' own.

**Short answer.** The claim holds in part. Agents have made it cheap to design, write and even prove a consensus protocol. They have not made it cheap to put one into service, to know that the proof is about the right thing, or to beat distance. So the ideas worth a second look are the ones that make protocols replaceable and mistakes harmless, not one more protocol.

## Worth a second look

**1. Replaceable consensus: seal, switch, replay (Delos, 2020).** The application sees one log. Underneath, a protocol can be sealed and another put in its place while the system runs. Facebook shipped on a shim over ZooKeeper in eight months, then swapped in its own protocol four months later without downtime.
*Why now:* agents can produce a protocol for each workload, so the scarce thing is a safe place to plug it in. The author of Delos now names evolution, not coding or proof, as the bottleneck for agents.
*What would still go wrong:* the seal rule and the shared layer must be right once, for everybody.

**2. Protocols shaped to one workload, found by agents and checked by machine (2026).** EPFL gave coding agents notes on 33 papers, a benchmark and a Lean framework. Two protocols came out that beat four published ones on mean latency in all eight test settings, over emulated network delays, for an estimated $85 and $199.
*Why now:* this is the most direct evidence for the claim under test, and also the best warning. Without the harness, the four fastest candidates were all unsafe. The proof covers the specification and not the code. Experts chose the sources, checked the meaning and removed useless parts.

**3. Fresh local reads by lease (quorum leases, 2014; Bodega, 2025).** Chosen copies may answer up-to-date reads alone; a write waits for all of them. Both EPFL protocols rest on this, and switching it off made them over seven times slower.
*Why now:* it fills a gap in this project, between an old read at a copy and a trip to the leader.
*What has not moved:* the write waits for its farthest reader. That is distance. Agents score low here, and relevance is what puts it on the list.

**4. Fencing at the resource, everywhere (leases 1989, Chubby 2006, Kleppmann 2016).** A lock holder that pauses can wake up and act too late. The cure is a rising number that every resource checks. It is well known and often left out, because each owner of each resource must add the check. Jepsen called etcd locks "fundamentally unsafe" for this reason.
*Why now:* an agent can find every guarded write in code you own, add the check and write the paused-holder test. Agents are also a new source of late, paused holders.
*What would still go wrong:* a third-party API with no field for the number cannot be fenced.

**5. Your method, inside the coordination service (extensible ZooKeeper, 2015; OpenReplica, 2012).** Both ran small user-written methods next to replicated state. The first reports more than ten times the speed on contended counters and queues. Neither was taken up as far as I could find. They are the nearest ancestors of an elastic object with only exclusive methods.
*Why now:* a host exists (Durable Objects), and agents can write and test the small methods.
*The caution:* demand for the general form was weak even when the speed was real.

LogAct (2026) is a new use of the old shared log rather than a revival. An agent logs what it intends to do, voters may block it, and another process can take over after a crash. It is a good candidate for a first real workload.

## Why things here failed or stayed small

- **The code structure was the price.** Burrows explains why Google built a lock service although it also had a Paxos client library: teams start with a prototype that was never shaped for consensus, and a lock needs two statements and one parameter. This barrier is human effort, and it can move. Elastic objects are on the expensive side of the same choice.
- **The proof stopped before the system did.** Google said so in 2007. In 2026 Antithesis reported bugs in every Raft implementation it tested, some of them in parts the published specification leaves out. Agents help on both sides: they write the bugs and find them.
- **Coupling spreads one fault to all.** In Isis one slow member slowed the group. In Tango one lost log slot could stall every partition. These are properties of the design. Agents do not touch them.
- **The gain vanished on hot data.** EPaxos is fast when commands do not conflict. A 2021 study found tails more than four times worse than Multi-Paxos when they do. Hot, conflicting state is this project's home ground.
- **Nobody pays for middleware.** That is Birman's own verdict on Isis: "Middleware doesn't sell." The group model survived inside other products.
- **Order was put in the wrong layer.** Cheriton and Skeen argued in 1993 that the network cannot know what the application means. Order won later, as a log of state changes. This supports classifying methods by their effect on state.
- **Some limits did move by themselves.** S3 gained conditional writes in 2024, so electing a leader no longer needs a separate cluster. Fast networks made virtual synchrony quick inside a data centre (Derecho), but adoption did not follow. Neither has to do with agents.

## What this project should look at next

**Prototype: a segment seam under exclusive methods.** Give the leader's ordered work three operations: append, seal, and start the next segment. Handoff, failover and a runtime upgrade then become one mechanism.
- *Test:* in the simulator, move a live object from a leader with one disk to a leader backed by three vaults, under load and faults.
- *Pass:* no call lost or applied twice, checked against the Blood model.
- *Stop:* if the seam needs more cases than the present handoff and failover together, drop it.

**Experiment: a fresh read.** Let the leader lease read rights to busy copies. An exclusive write waits for them, or for the lease to end. Sweep the read-to-write ratio and find where this beats going to the leader. Include a clock that runs slow: the failover study already showed that this assumption carries weight.

**Failover: try the small register first.** Before merging the current patch, model the "who leads, which generation" record as a CASPaxos register over three objects. Azure Cosmos DB uses that protocol for this same job. Compare its size and its cases with the patch. Add a conditional write in an object store as the simple baseline to beat.

**Small addition: a fence number.** Return one from every claim, with a tested wrapper for SQL and object storage. This is useful even if nothing else here is built, and it fits the job-slot lead in `plan/hot-objects.md`.

**Read closely, in this order:**
1. *Virtual Consensus in Delos*, for the seal rule.
2. *The End of Consensus Research?*, sections 6 and 7, for how agents fail at this.
3. *Bodega*, for lease rules. The EPFL study reports a safety flaw in its optional early-accept step, so leave that out.
4. *The FuzzyLog*, for a cleaner account of merges and exclusives as one partly ordered log.

**Do not build** a token ring, a leaderless protocol for exclusive methods, or anything that needs the network switch.

## What I could not verify

- **Reading depth.** I opened every source. I read six in full. For the other papers I read the abstract and searched the text for passages, and they are marked `abstract` even where the full text was open. For the EPFL paper I read most of the main body, but not the appendices or proofs. The Corosync source is Wikipedia, marked `secondary`.
- **"Never adopted" often means "I found no use".** That applies to WPaxos, the FuzzyLog, Sinfonia, Boxwood, extensible ZooKeeper, NOPaxos, Astrolabe and the Paxos-to-Raft method. I found no author's statement of why for any of these. Private use is possible.
- **LogDevice** was archived in January 2022. The reason is not given.
- **Birman's reply** to Cheriton and Skeen: I could open only its abstract page. The PDF was behind a bot check.
- **Generalized Paxos, JGroups, Transis and Vertical Paxos** have no entries. The Generalized Paxos paper could not be opened. For the others I gathered too little evidence for an entry.
- **The 2026 results** (EPFL, Agora, LogAct) are the authors' own and very recent. I found no independent repetition.
- **Cassandra's Accord:** the 6.0 branch says alpha 3. I did not find a date for a stable release.
- **Some first-release years** (Horus, for example) are from general knowledge and not checked against a source.
