# Objects, actors, RPC and capabilities: what deserves a second look

Survey date: 2026-12-25. The 28 entries are in [objects-actors.jsonl](objects-actors.jsonl). Names in `code` are entry ids.

**Short answer.** "One object, many copies, its own replication policy" is an old idea. It was built at least four times and never taken up. Two of the reasons have changed: such systems are now hosted for you, and writing a policy for one object is now cheap. One reason may not have changed: few people asked for it. The closest earlier product shipped inside Orleans and was removed.

## Five ideas worth a second look

**1. A replaceable protocol per object** (`globe-distributed-shared-objects`, `sapphire-deployment-managers`). In Globe (1999), each object carried its own replication part, separate from the application code. In Sapphire (2014), a class names a "deployment manager", and the paper lists 26 of them, each 10 to 177 lines long.
*Why now:* Globe's authors blame the installation, which needed more than 20 external packages per site. Hosting removed that. Agents remove the other cost: writing and tuning a manager for one application. A deterministic simulator can reject bad ones, and this project has one.
*What still goes wrong:* a protocol passes its tests and loses a write in a rare schedule. This project's own random tests have missed such defects.

**2. Promise pipelining for calls to a far leader** (`promise-pipelining`). The caller sends call two to the result of call one before it arrives, so a chain costs one round trip. The idea is from 1988, and Cloudflare now ships it.
*Why now:* mostly because async code became normal and callers moved far away, not because of agents. It attacks distance, the one cost here that cannot be engineered away. It adds no copies and no new consistency rule.

**3. A language subset that cannot do harm** (`waterken-joe-e`). Joe-E was Java without global state or ambient access. A checker accepted or rejected each class.
*Why now:* the whole cost fell on the programmer, who lost most of the library. An agent rewrites until the checker accepts. Cloudflare's Code Mode already runs generated TypeScript with no network and only the objects it was handed. This is the only entry I scored 3 for agents.
*What still goes wrong:* someone hands over an object that can do too much.

**4. Permissions that the holder can narrow** (`macaroons`). Fly.io, which calls itself the largest user, says its customers "don't really take advantage of token features". People do not narrow a token at each step. A program that starts sub-agents can, and a 2026 IETF draft proposes a format for that.
*The gap:* a token can limit what is allowed, but a shared total such as a budget needs a counter. That is what a `quantity` field is.

**5. Policy rules written from a trace** (`plasma-elasticity-rules`). PLASMA kept scaling rules in a second small program beside the actors. People rarely know which numbers to write. An agent can replay a trace and revise. Agents have done this for processor caches (ArchAgent, 2026); I found no such result for replicated objects.

## The pattern

- **The interface was rarely the problem.** Globe, Sapphire, SOS and Argus all report that applications were easy to write. What was hard was writing the inside of a replicated object (SOS), installing the system (Globe), or finding a runtime that people already used (Sapphire, by my reading).
- **Ideas survived when they moved into something popular.** E's promises reached JavaScript. Sandstorm's grains became Durable Objects. Axum's ideas went into C# and .NET libraries. The original languages stayed small or ended. Agents may strengthen this: they write common languages best.
- **Hiding distance failed on principle.** *A Note on Distributed Computing* (1994) said it first. Emerald's authors later called the promise of one simple meaning for moving objects "illusory" once objects must be replicated. Agents change nothing here.
- **Several failures were not technical.** Jini had a restrictive licence and no device market. Sandstorm made two sales. Akka lost part of its community over a licence. CORBA's standards process approved specifications that nobody had implemented.
- **Demand is the weak point.** Orleans removed replicated actors across regions in 2020. A request to bring multi-cluster support back has been open since January 2022. The comments ask for data that stays in a region, clients that reach another cluster, and links to on-premise sites. None that I read asks for one hot object copied to many places. This agrees with the project's own finding that it has no verified buyer.

So the claim under test holds only in part. Of 28 entries, 7 score 2 or 3 for agents. Five of those 7 were held back by programmer effort. New languages (5 entries) score 1 each, because hosting, maintenance and trust remain. Entries stopped by distance, partial failure or business score 0 or 1.

## What this project should do next

1. **Read closely: *Geo-Distribution of Actor-Based Services* (OOPSLA 2017).** It is the nearest relative, and the existing survey does not discuss it. It lets each operation choose fast or exact, on one object, and tests stock that must not be oversold. Copies gave *lower* total throughput than one instance when all servers were busy, because coordination is extra work. Batching at one instance gave a factor of seven. Section 4.4 is a ready-made benchmark: add a `quantity` field as the missing case.
2. **Experiment: pipelined exclusive calls.** Let a client send "hold, then claim, then confirm" as one message, with an idempotency key per step. Measure it for the elastic object and for the central one. It will probably help both, which would make the baseline harder to beat. That is worth knowing before more work on copies.
3. **Primitive to prototype: an object with a pluggable protocol.** Define the smallest interface between methods and replication. Put three protocols behind it: one central node, a primary with read copies, and today's elastic protocol. Run the workload atlas over all three. If one interface holds them, "wrong tool" rows become "other manager" rows. Only then let an agent write a fourth, and count how many attempts the stress harness rejects.
4. **Small and cheap: a checker for object files.** Refuse outside variables, clocks, randomness and network access. Today this is a rule in `AGENTS.md`. Have agents write objects with and without the checker, and count those that break replay.
5. **On paper first: a splittable spending permission.** A token names an object, a share of a quantity and an expiry, and a holder can split it without a call to the leader. The hard question is how a share comes back when its holder dies. The rule that a token is in one place must still hold.

Do not build three-party handoff yet (`three-party-handoff`). Its designer left it out for ten years and says it proved not that important. Count forwarded calls in the atlas first.

## What I could not verify

- **Why Orleans dropped multi-cluster support, in full.** The release note and the pull request give only the technical reason. "Few users" is my guess from the issue thread, not a statement by the team.
- **Why Sapphire, PLASMA, Cloudburst, Clouds, live objects and Joe-E stopped.** I found no retrospective by their authors. Their blockers are judgements.
- **The Emerald authors' retrospective.** I could not open it. The quotes come through Christopher Meiklejohn's notes and are marked `secondary`.
- **Subcontract.** I read the patent and a catalogue record, not the paper. Confidence is low.
- **Wallaroo's move from Pony to Rust.** I read the public discussion, not the company's post.
- **Per-document replication for the web** (Pierre, van Steen, Tanenbaum, 2002). Its abstract, seen only in search results, says one strategy per document beats any single one. I could not open it, so it is not an entry. It would be the best evidence for idea 1.
- **Adoption numbers** for Akka's replicated entities, Orleans transactions and Goblins. I found none.
- **How sources were read.** `full` means that I had the full text and read the parts that bear on the entry, not every page. Two INRIA sources and the CORBA article were read through the Internet Archive, and one discussion through a mirror. I checked by script that every quote occurs in the text I downloaded, ignoring spaces, case and punctuation.
