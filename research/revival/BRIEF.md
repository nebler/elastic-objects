# Brief for the prior-art surveys

Each of the ten surveys of round three was written by one agent that got this brief, an area and a file name (`<slug>`). Round four added two surveys under the same brief with new areas: (11) how industries handle one hot, contended object in production (`industries`), and (12) peer-to-peer systems, payment and state channels, grid and high-performance computing, and edge programming models (`p2p-grid-edge`).

You are one of ten research agents working at the same time in a public research repository in your working directory. This is web and library research only. You run no test suites and build nothing.

Context. This project built a research prototype of a distributed-systems primitive called "elastic objects": one logical stateful object that a platform copies across regions when it gets hot. Its methods are read / merge / exclusive, and bounded amounts are split between copies by escrow. Two rounds of studies showed that it is safe in simulation but wins in few places. Read PLAN.md for that (ten minutes), then research/prior-art.md and research/db/README.md.

The owner now wants to look much wider: what other distributed-systems primitives and ideas exist, especially ones that failed, were never adopted, or could not work under the limits of their time, and that deserve a second look now that software agents (LLM coding agents) write, check and migrate most code. The claim to test, not to assume: many good ideas died of human cost (annotations, proofs, a new language, a hand-written protocol per application, migrations, operations knowledge), and that cost has fallen; ideas that died of physics, economics or a trade-off nobody wants have not changed.

The ten areas, so you can stay in yours and leave the rest: (1) distributed objects, actors, RPC and capabilities; (2) group communication, consensus toolkits, coordination services and shared logs; (3) replicated data, weak and mixed consistency, sync engines; (4) languages and program analysis for distribution; (5) transactions, deterministic databases and sagas; (6) durable execution, serverless state and orthogonal persistence; (7) mobile code, process migration, shared memory across machines, single-system-image operating systems, tuple spaces and placement; (8) verification, model checking and testing of distributed systems; (9) the industry graveyard of products and companies; (10) earlier attempts to automate distribution, and what agents change.

Your area and your slug are in your task.

In your area, find entries in all four of these groups:
1. Prior art that matters: the ideas that define the area.
2. Prior art that failed: it was tried and given up, or the product or company ended. Say what exactly failed, and who says so.
3. Prior art that never got adoption: it worked and was not taken up. Say why, with evidence and not folklore.
4. Prior art that could not work under the limits of its time, where the limit has since moved. Keep limits of hardware and network apart from limits of human effort. For human effort, say precisely what an agent would now do that people would not do, and what would still go wrong.

Be skeptical in both directions. "It was ahead of its time" is not a finding: name the limit and show that it moved. If an idea failed for a reason that agents do not touch, say so and score it low. Prefer the authors' own retrospectives, post-mortems, "why X failed" talks, adoption numbers and the criticism of the time over later summaries. Do not repeat what research/prior-art.md and research/tails-and-ownership.md already cover; point to them and go wider.

Write two files and nothing else:

A. research/revival/<slug>.jsonl with 20 to 30 entries, one JSON object per line, with exactly the fields described in research/db/README.md. Fewer good entries are better than many thin ones. Check the file with `python3 research/db/build.py --check research/revival/<slug>.jsonl` until it prints ok. An example of the shape (the content is a placeholder):
{"id": "isis-virtual-synchrony", "name": "Isis and virtual synchrony", "year": 1987, "who": "Ken Birman and colleagues, Cornell", "kind": "system", "what": "...", "status": "niche", "why": "...", "blocker": "programmer_burden", "agent_unlock": 1, "agent_why": "...", "relevance": 2, "relevance_why": "...", "try": null, "confidence": "medium", "sources": [{"url": "https://...", "title": "...", "year": 1987, "quote": "a short direct quote", "read": "full"}]}

B. research/revival/<slug>.md, a report of at most three pages. Lead with the three to five ideas most worth a second look, and why now. Then the pattern: why things in this area failed or were not adopted. Then what this project should look at next, concretely: a primitive to prototype, an experiment to run, a paper to read closely. Then what you could not verify.

Rules:
- Every entry needs at least one source that you opened. Mark each source `full`, `abstract` or `secondary` honestly, and give a short direct quote. Do not invent quotes, dates or numbers. If you could not open something, say so and lower `confidence`.
- Score `agent_unlock` and `relevance` strictly by the scale in research/db/README.md. A 3 should be rare.
- Do not put the repository owner's name, email, or the repository's name in any web request or search.
- Do not write absolute local paths (anything starting with /Users) into any file.
- Edit no other file. Do not commit, push, deploy, call paid APIs, post or send anything anywhere.
- Do the work yourself; start no sub-agents. Never kill a process you did not start.
- Write plainly in short sentences for a reader who has not seen your work.
Final message: the three to five ideas most worth a second look, then what you could not verify, then the two files you wrote.
