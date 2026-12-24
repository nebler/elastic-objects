# Elastic objects and coding agents

Research date 2026-12-24. Web claims carry a link to the page they came from. **Unverified** marks what I could not confirm from a primary source. Judgements about fit are mine. The example that goes with this file is `examples/agent-swarm/`.

## The short version

An agent's own state (its conversation, its sandbox, its plan) has one writer. A plain Durable Object, actor or durable workflow is the right home for it, and most agent platforms already work that way.

What does not fit one single-threaded object is what a *fleet* shares: one budget, one task list, one status board. Of those, the strongest case is the **budget**, for a reason that has little to do with throughput. Two of the three large LLM gateways I checked say in their docs that spend can go over the limit. Escrow gives a hard cap without a round trip per call.

Scale matters too, and it cuts against us. Published fleets run tens to hundreds of agents on one project. In our model one plain object handles 500 agents with no refusals. Below roughly a thousand agents on one object, the gain is latency for remote agents, not capacity.

## How platforms keep shared state today

| Platform | Where the hot shared object is | How it is scaled today | Would an elastic object help? |
|---|---|---|---|
| **Cloudflare Agents SDK** | Each agent is a Durable Object with its own SQLite. [Sub-agents](https://developers.cloudflare.com/agents/runtime/execution/sub-agents/) are co-located child objects with isolated storage, and the parent coordinates them | One object per logical unit. The [DO guide](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/) gives a soft limit of 1,000 requests/s per object and warns against one global object | Not for the agent. Yes for what many parents share: an account-wide budget or a fleet board |
| **Rivet** | One actor per agent. An [agentOS](https://rivet.dev/agentos/) VM is an actor with its own filesystem, state and session history | The app picks keys and shards (`research/landscape.md`) | Same split. `adapters/rivet/` covers that path |
| **Vercel eve, Workflows, Sandbox** | [Session state](https://eve.dev/docs/concepts/execution-model-and-durability) is private to a session, and a subagent gets its own context and session: "nothing crosses the boundary implicitly" | Durable steps per session. Cross-session state is left to a store of your choice. Sandboxes have [concurrency and vCPU-rate quotas](https://vercel.com/docs/vercel-sandbox/pricing) | Overkill per session. Useful for a budget or a sandbox-slot pool shared by many sessions |
| **Temporal** | One workflow execution per agent; signals for input | [Cloud limits](https://docs.temporal.io/cloud/limits): aim for five or fewer signals per second per execution, at most 10,000 signals in total and 10 updates in flight | A workflow is the wrong place for a fleet-wide counter. An object beside it, plain or elastic, is right |
| **Restate** | [Virtual Object](https://docs.restate.dev/foundations/services) per key: a single writer plus concurrent readers. AI agents are a listed use | Partition by key | The read/exclusive split already exists here. Merge, escrow and regional copies do not |
| **Inngest** | Concurrency keys and throttles, including account-wide keys. [Constraint API](https://www.inngest.com/blog/announcing-the-constraint-api): checks and expiring capacity leases in Redis Lua | Redis sharded since 2024; a move to FoundationDB is planned | Its leases are close to escrow, run centrally. Leasing capacity to a region is the part that is missing. Their post does not say how one hot key is handled |
| **LangGraph** | [Checkpointer](https://docs.langchain.com/oss/python/langgraph/checkpointers) rows keyed by `thread_id` | A database. Overlapping runs on one thread are handled by [double texting](https://docs.langchain.com/langsmith/double-texting), which is a LangSmith Deployment feature and not in the open-source framework | No. One thread is one conversation. It needs a queue, not copies |
| **Claude Code agent teams** | A [shared task list](https://code.claude.com/docs/en/agent-teams) in `~/.claude/tasks/`, and JSON mailbox files | Local files on one machine. The docs suggest starting with 3–5 teammates | Overkill |
| **Codex subagents** | The parent [waits for its children](https://learn.chatgpt.com/docs/agent-configuration/subagents) and returns one consolidated answer | A cap on open threads | Overkill: a tree with one owner |
| **Cursor's long-running fleets** | First a shared coordination file, later one repository | See the next section | Partly. Their lasting fix was structure, not a faster store |
| **Anthropic's C compiler run** | [Lock files in `current_tasks/`](https://www.anthropic.com/engineering/building-c-compiler), pushed through git, with 16 agents and no orchestrator | Git rejects the second push, and that agent picks another task | A claim method is simpler than git as a lock server. At 16 agents a plain object is enough |
| **MCP servers** | Until this year, a protocol session per client. The [2026-07-28 spec](https://blog.modelcontextprotocol.io/posts/2026-07-28/) removed it: any request may land on any instance, and state travels as explicit handles | Round-robin over stateless servers | A stateful tool now needs somewhere to keep the state behind a handle. Usually a plain object per handle. An elastic one only when every client shares one handle |
| **Letta** | [Shared memory blocks](https://docs.letta.com/v1-sdk/memory/shared-memory) | The docs grade tools by safety: `memory_insert` is safe (append-only), `memory_replace` mostly, `memory_rethink` is last-writer-wins and loses concurrent updates | Good fit in shape: insert is a merge, rethink is exclusive. That table is our classification, found independently |
| **Mem0, Zep** | A memory store. Mem0 [partitions by user, agent, app and run id](https://docs.mem0.ai/platform/features/entity-scoped-memory) | Vector and graph databases. How either orders concurrent writers to one scope: **unverified** | No. The hard part is extraction and retrieval, not one hot key |
| **Cloudflare AI Gateway** | A spend counter per rule | [Docs](https://developers.cloudflare.com/ai-gateway/features/spend-limits/): limits are "eventually consistent", and a burst of concurrent requests "can briefly exceed the limit" | **Yes** |
| **Vercel AI Gateway** | A spend counter per team, project, key or user | [Docs](https://vercel.com/docs/ai-gateway/observability-and-spend/budgets): spend is checked before each request, but "the request that crosses the limit can still finish, so total spend can exceed your budget" | **Yes** |
| **LiteLLM** | A [Redis counter shared by every worker](https://docs.litellm.ai/docs/proxy/fail_closed_budgets), with reservations | By default a request that does not fit is admitted with a smaller hold, and if Redis is down it is admitted on local memory. The opt-in strict mode refuses it, with 503 if a hold cannot be written | **Yes**, and the closest existing design: it reserves the worst case first, as `SwarmBoard.reserve` does. It is one central Redis, so remote regions pay the round trip |
| **Workers rate-limit binding** | A counter per location | [Docs](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/): approximate, counted separately in each location. For a strict global limit they point to Durable Objects | **Yes**: escrow is the version that is both strict and local, with refill added by hand |

## What the published fleets ran into

[Cursor](https://cursor.com/blog/scaling-agents) is the best public evidence on contention, and it supports us only in part. Agents coordinated through a shared file with a lock. Twenty agents slowed "to the effective throughput of two or three, with most time spent waiting". Agents held locks too long, or failed while holding them. Optimistic concurrency was simpler and more robust, but deeper problems stayed: with no hierarchy, agents avoided the hard tasks. What worked was planners that create tasks and workers that do them. Hundreds of workers then pushed to one branch. A later run peaked at [about 1,000 commits an hour](https://cursor.com/blog/self-driving-codebases), and the bottleneck was disk, not coordination state.

So:

- An exclusive `claim` with a lease and a fencing number removes the lock problems: the call returns in one round trip, a dead holder expires, and a late one is refused. A **plain** Durable Object does that too.
- 1,000 commits an hour is 0.3 a second. No merge queue is limited by a single writer. It is [limited by CI time](https://mergify.com/blog/merge-queues-and-ai-coding-agents).
- An elastic object does not decide who should do what.

## The five best uses, ranked

1. **Fleet budgets and rate limits** (escrow). Dollars, tokens per minute, sandbox slots. It is checked on every model call, from every region, and going over costs money. Reserve the worst case, spend locally, return the rest. This is worth having at 50 agents if they sit in several regions, because the cap is hard and the check stays in-region. Money caps work today. Per-minute limits need a refill that the runtime does not have.
2. **The swarm board** (all four classes). Status, claims, findings and heartbeats for one large job. Capacity matters only past about a thousand agents. Before that the gain is that reads and reports cost about 4 ms instead of a cross-region trip.
3. **Findings and shared memory that only grows** (merge). "Has anyone already seen this failing test?" Keyed by content, duplicates become votes. This is Letta's `memory_insert` with regional reads.
4. **Usage metering and heartbeats** (merge). Tokens, cost and liveness per agent. Each agent sends its running total, so a lost or repeated report is harmless.
5. **Slot pools: preview environments, GPUs, sandboxes** (escrow plus lease). A slot must come back when its holder dies, so this needs expiring grants that the runtime does not have. That is why it ranks last.

## Where it is the wrong tool

- **An agent's session, plan or conversation.** One writer. Use a Durable Object, an actor or a workflow.
- **A small team on one machine.** Files with locks are fine for five agents.
- **File and branch locks.** These are exclusive operations on keys that have nothing to do with each other. Use one plain object per file or branch. Putting them all in one elastic object sends every lock through one leader for no reason.
- **A merge queue.** Low rate, strictly ordered, and slow because of CI.
- **A task queue made only of claims.** Every claim goes to the leader. In our runs a claim is *slower* on the elastic object than on the plain one (`examples/agent-swarm/README.md`). Shard the queue instead.
- **Editing the same text.** That is a document CRDT (Yjs, Automerge) or git.
- **Durable steps, retries and timers.** Temporal, Restate, Inngest and Workflows do this. An elastic object is state beside them, not a replacement.
- **Anything that needs an exact answer now.** Reads and heartbeats lag. A lease must be much longer than the gossip delay, or live agents lose their tasks.

## Can an agent classify methods automatically?

Partly. A coding agent can propose a class, a tool can look for a counterexample, and a person should still confirm the `merge` and `escrow` choices.

**Static analysis.** Finding reads is easy when mutation is visible in the type. [Akka](https://doc.akka.io/sdk/event-sourced-entities.html) does it with a return type, and Blood with a service row (`research/landscape.md`). In TypeScript nothing stops a method from mutating `s`, so a checker has to run the method and compare.

Finding merges is hard. [Bailis et al.](https://arxiv.org/abs/1402.2237) give the right question: do concurrent runs, once merged, still satisfy the application's invariants? They also note that commutativity and invariant confluence are undecidable in general. Blood's effect rows do not settle it either: they show *which* capabilities a method uses, not that two calls commute (`SYNTHESIS.md`, `blood/ticket_sale.blood`).

**Escrow needs the invariant.** A checker can tell that `buy` conflicts with itself. It cannot tell that the conflict is over a bounded number and not over an identity. A person or a model has to say so.

**Property tests** are the practical middle, and they are well established for CRDTs ([example in Rust](https://dev.to/dittolive/testing-crdts-in-rust-from-theory-to-practice-3l39)). `examples/lib/classify.ts` implements this. For each method it takes a reachable state `s` and two calls `a` and `b`:

1. No delta and no mutation in any trial: suggest `read`.
2. Run both from `s` on two replicas and join. If the state and both results match `a; b` and `b; a`, suggest `merge`.
3. Otherwise suggest `coordinate`, and print the counterexample.
4. Apply `a` again after `a`. If the state changes, a client retry double counts. The method can still be a valid merge.

It also checks that `join` is commutative, associative and idempotent, and that it neither changes `from` nor keeps references into it.

On `TicketSale` and `SwarmBoard` it agrees with every declared class. It also turned up two points worth knowing:

- **The three laws are not enough.** A counter where every replica writes the same slot passes all three and still loses updates. Only step 2 finds it. It is probably the easiest mistake for a person or a model to make.
- **An idempotent delta is not an idempotent call.** `TicketSale.join` is a correct merge, but a client that retries after a timeout is counted twice. `SwarmBoard.report` is safe because the caller sends a running total.

Limits: these are tests, so "merge" means "no counterexample found". The argument pools must be small enough to make calls collide. The states come from the object's own methods, so a wrong method can hide a state. Methods that use randomness or the clock need both passed in.

The loop for a coding agent is: write the object, run `npm run classify` in `examples/`, read the counterexample, fix the class. `AGENTS.md` has the decision procedure.
