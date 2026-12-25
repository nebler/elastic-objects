# Short forms

Drafts for the owner. Nothing here has been posted.

## Hacker News

**Read this first.** The site guidelines say "Please don't put generated text in HN posts" and "Don't post generated text or AI-edited text" ([guidelines](https://news.ycombinator.com/newsguidelines.html), read 2026-12-25). An agent wrote this file. So **do not paste the comment below, and do not edit it into shape. Close this file and write your own.** The draft shows which facts belong in it. The same goes for every answer in the thread, including those in [`faq.md`](faq.md).

The [Show HN rules](https://news.ycombinator.com/showhn.html) add three hurdles:

- "Don't post quickly-generated one-offs; anybody can do that now." The first commit is from 2026-12-24. Agents wrote it in about a day. This is the most likely reason for a flag, and age alone will not fix it. Your own work on the deployed run and the benchmark would.
- You must have "worked on [it] personally" and be around to discuss it. Before you post, you should be able to explain the three bugs, `leaseMs`, and why a returned unit never goes back into a share, without notes.
- Blog posts are not Show HNs. Submit the long post as an ordinary link, or the repository as a Show HN. Do one, not both in the same week.

**Recommendation:** submit the long post as an ordinary link, under its own title. Keep the Show HN for the deployed run.

**Titles**

| Use | Title |
|---|---|
| Ordinary link | Three ways our simulator sold the same ticket twice |
| Show HN, later | Show HN: Elastic Objects – one stateful object, several copies, one stock |

**What the first comment must contain** (draft of the content, not text to paste)

> I wanted to know what it takes to run several copies of one stateful object when they share a limited number, such as tickets or credits. Each copy gets a share and sells from it. That idea is decades old (escrow, bounded counters), and Akka has much of the rest.
>
> What to know before you spend time on it: it has never run on deployed Durable Objects, it has no failover, and nobody uses it. The numbers are from a simulator or one laptop with modelled capacity. AI agents wrote the code, the tests and the reviews; I directed them.
>
> The part I find interesting is the list of bugs. It sold tickets twice after a lost reply, after a repeated message and after a negative amount. The reviews are in the repository, including how many planted faults the test harness missed.
>
> To try it: clone, `cd runtime && npm ci`, `npx vitest run --project sim examples/quick-start`. If you find a sequence of calls that sells a unit twice, I would love the seed.

## Thread, 8 posts

Each is under 280 characters.

1. Two copies of one ticket counter will sell the same ticket twice, unless you never copy the number and hand out pieces of it instead. We built a prototype that does this. Here are three ways it still sold tickets twice. (All in a simulator; it was never deployed.)
2. Setup: ten tickets. Berlin holds 0 to 3, Singapore 4 to 6, a leader keeps the rest. Each region sells what it holds without asking. Databases call this escrow. It is decades old, and it is not our idea.
3. Bug 1, a lost reply. Berlin returns ticket 3. The leader takes it, but the answer is lost. Berlin thinks it failed and keeps the ticket. Now two places own it. "No answer" does not mean "did not happen".
4. Bug 2, a late duplicate. The leader forgot which returns it had already applied. An old message arrived again, and sold tickets went back into the pool. 82 units sold twice in 10 simulated runs.
5. Bug 3, minus five. addTickets(-5), then addTickets(5). The serial counter moved back, and five numbers were issued again. No network fault at all. No test had tried a negative number.
6. One study and six reviews: each found defects. The final code passed 250 random runs with crashes and lost messages. Then the reviewer planted six faults, and that harness noticed two. Clean runs are evidence, not proof.
7. Where it is the wrong tool: strict order, independent keys, the last 1% of stock (in simulation it is slower there than one leader). It has no failover and no users. AI agents wrote the code and the reviews.
8. The write-up, the code and each round's findings: [LINK]. If you hand out quota or credits in several regions, what do you do today? "A fixed split is fine" is a useful answer.

## Blurb, 100 words

> Elastic Objects is a research prototype for one stateful object that gets too busy, or too far from its users, for a single machine. The runtime runs several copies of it. Reads and mergeable writes happen on a nearby copy, ordered writes on one leader. A limited quantity, such as tickets, is handed out in shares, so a copy can sell without asking. The ideas come from escrow, CRDTs and Akka. The repository contains the runtime, a deterministic simulator, a contract with tests, and the findings of seven rounds of review. It has not been deployed and has no failover.

## Talk abstract

**Title:** Three ways to sell the same ticket twice

> Splitting a limited number across machines looks easy. Give each region a share, let it sell locally, and move units when one runs low. The idea has been in databases for decades, and it comes back whenever somebody builds a quota service, a rate limiter or a stock counter.
>
> We built it as a runtime for stateful objects, and then spent most of the effort trying to break it in a deterministic simulator. This talk replays three failures that sold the same ticket twice: a lost reply, a late duplicate and a negative number. For each we look at the wrong assumption, the smallest history that shows it, and the rule that removes it.
>
> The second half is about the tests. Our random harness passed 250 runs and then noticed two of six faults we planted. What did the other four have in common, and what caught them?
>
> You will leave with a checklist for any system that hands out leases, quota or stock. It is not a product talk: the runtime is a prototype that has not been deployed.

*Level:* intermediate. *Length:* 25 to 40 minutes. *Demo:* the simulator, replayed from a seed; no network needed. *Speaker:* [SPEAKER].

**Open before you submit it:** "what did the other four have in common" has no written answer yet. `reviews/round3.md` §5 lists them: a late report, units of a removed field, compaction without a new log, early eviction of keys.
