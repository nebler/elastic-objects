# Targeted notes

Drafts for the owner. **None has been sent.** Each is under 150 words, with one relevant thing and one ask.

Before you send any:

- Send them one at a time, by hand, in your own words. A generated note to a maintainer costs you the reply.
- Publish the repository's licence and the site first, and pin links to a commit.
- Say how it was made. Each note has the line.
- Do not name anybody as interested, reviewing or supporting without their consent.
- I did not look up personal addresses. Use the public channel in the last column.

| Note | Send when | Public channel |
|---|---|---|
| 1 Blood | soft launch | [issues](https://github.com/anomalyco/blood/issues). The README welcomes ideas and does not take outside pull requests |
| 2 Rivet | soft launch | GitHub issues or discussions of [rivet-dev/rivet](https://github.com/rivet-dev/rivet) |
| 3 Cloudflare | after the deployed run; the question alone can go earlier | the Durable Objects channel of their developer Discord, or the workerd repository |
| 4 LLM gateways | after the benchmark | a discussion in the project's repository |
| 5 Bounded counters | soft launch | the address on the paper |
| 6 CALM, lineage-driven fault injection | soft launch | the authors' university pages |
| 7 MRV | when the benchmark is being designed | [nuno-faria/mrv](https://github.com/nuno-faria/mrv) |

## 1. Blood and Anomaly maintainers

> **Subject: A lost-reply history for pkg/verify?**
>
> I have a small protocol bug that may suit `pkg/verify` as an example. Two nodes hold parts of a fixed number of units. One returns a unit, the reply is lost, and it takes the unit back. Now the unit exists twice. The model has two holders, a pool and a lossy channel, and the property is one sum.
>
> It comes from Elastic Objects, a TypeScript prototype for shared quotas. We also compiled its ticket logic with Blood 0.0.21, but the runtime does not depend on Blood. AI agents wrote the code.
>
> I know that you do not take outside pull requests. Would an issue with the model, the broken rule and the fixed one be useful to you, or is that not the kind of example you want there?
>
> [NAME], [LINK]

## 2. Rivet

> **Subject: Is it guaranteed that a replaced actor can't commit?**
>
> We ran a stateful protocol on RivetKit and engine 3.1.5, locally. In one test we freeze an actor's process with SIGSTOP, let a replacement start, and wake the old one. The old actor still believes that it is in charge. In three runs it never managed to acknowledge a write, so our protocol stayed correct.
>
> We concluded from this that the engine refuses storage commits from a replaced activation. We did not trace it, and our safety depends on it.
>
> Is that a guarantee you intend to keep, and is it written down somewhere? If not, I would open an issue with the test.
>
> The project is a prototype, written by AI agents and not deployed. The adapter's README also lists twelve places where our host interface leaked, in case that is useful.
>
> [NAME], [LINK]

## 3. Cloudflare Durable Objects engineers

> **Subject: Can a replaced Durable Object still commit?**
>
> We have a prototype on Durable Objects where one logical object is a leader plus several copies, each selling from its own share of a limited stock. It has only run in local workerd and a simulator. AI agents wrote it.
>
> Its safety rests on one assumption about your platform: once a new instance of an ID has started, an older instance can neither commit to storage nor release a reply that waits for a commit. We fence with an epoch in a directory object, but that is a second line.
>
> Does that hold in production during network partitions, code updates and evictions? A yes, a no or a link is all I need.
>
> [NAME], [LINK]

## 4. Maintainers of LLM gateways

Written for LiteLLM. For another gateway, first read its budget code and replace the second paragraph. Do not post it under Bifrost issue 3547: another developer has already asked for customers there (`plan/demand.md`).

> **Subject: One budget across two regions**
>
> Your multi-region guide says that a 100 RPM allowance in each of two regions can permit 200 across them, and that a global quota needs its own design. I am studying that case for prepaid credits. Each region holds a share, spends it locally and borrows when it runs low.
>
> It is a prototype and not something to install. LiteLLM already reserves an estimate before each call, so the open question is only what happens between regions.
>
> Do you know an operator for whom one allowance is really spent in several regions at the same time, and who dislikes both options, a central Redis and a limit per region? One name, or "nobody asks for this", would help me decide whether to go on.
>
> [NAME], [LINK]

## 5. Authors of the bounded counter (Balegas, Preguiça and others)

> **Subject: Bounded counters when replicas come and go**
>
> Your 2015 paper is the idea behind a prototype I am working on: copies of a stateful object that spend rights to a limited stock.
>
> We moved rights with numbered messages, and got it wrong twice. A lost reply left a right in two places, and a late duplicate was applied again after we had forgotten its number. As I understand your design, transfers are recorded in the replicated state itself, so a repeated one does no harm.
>
> Our replicas are created and removed with demand, and that record would grow with each replica that ever existed. Did you find a safe way to drop a replica that has left? A pointer to later work would be enough.
>
> The code is a prototype by AI agents, and the bug histories are public.
>
> [NAME], [LINK]

## 6. Peter Alvaro and Joseph Hellerstein (CALM; lineage-driven fault injection)

> **Subject: Four planted faults that random testing missed**
>
> We use CALM's line as an API: methods that commute run on any copy, the others go to one leader. The prototype has a deterministic simulator with random message loss, repeats and crashes.
>
> It passed 250 seeds. Then we broke six mechanisms on purpose, and it noticed two. One that it missed needs a finished replica, a compaction and a late report, in that order.
>
> That looks like a case for lineage-driven fault injection: start from a good outcome and ask which lost or late message could have prevented it. Before I build it: does the approach extend to repeated and late messages, or only to losses and crashes? A yes, a no or a paper is plenty.
>
> The code and the reviews were written by AI agents; the four misses are documented.
>
> [NAME], [LINK]

## 7. Nuno Faria and José Pereira (MRV)

> **Subject: A fair benchmark against MRVs**
>
> I am planning a benchmark for one hot, bounded number: a single row, a fixed split, MRVs, and a prototype that moves shares between copies of an object in different regions. AI agents wrote the prototype, and it has not been deployed.
>
> I expect MRVs to win inside one database, and I would like to show that fairly rather than set them up to lose.
>
> Which configuration of your implementation, and which workload from the paper, should I use so that you would accept the result? I will send you the numbers before I publish anything.
>
> [NAME], [LINK]
