# Launch plan

Drafts are in [`launch/`](../launch/). Nothing has been published, sent or applied. Written 2026-12-25.

## Decision

**Launch the bug record, not the primitive and not a product.** The title is "Three ways our simulator sold the same ticket twice". It is the only lead that is fully backed today, and it asks the right readers for what the project lacks: somebody outside it who tries to break it. The primitive is the setting of the story. The product (a prepaid allowance) is the question at its end. The argument is in [`launch/positioning.md`](../launch/positioning.md).

**Do it in two steps.** A soft launch to a few experts can follow within days of fixing the basics. The public launch waits for a run on deployed Durable Objects and a comparison with the simple designs.

Why wait, if the bug story is true without them? Because the first two questions in any thread will be "has this run anywhere?" and "why not a sharded counter?". Today the answers are "no" and "we did not measure". You get one first impression, and those two answers would be it.

## Sequence

### Step 0: basics (owner, hours)

| | Task | Done when |
|---|---|---|
| 0.1 | Choose a licence | GitHub shows it |
| 0.2 | Apply or edit the [proposed README](../launch/proposed/README.md) and the [description](../launch/proposed/repo-description.md) | No text breaks a rule in [`claims.md`](../launch/claims.md) |
| 0.3 | Put the docs site online | The homepage link answers |
| 0.4 | CI for `runtime/` and `examples/` | Green on a machine that is not the owner's laptop |
| 0.5 | Mark old results as old (`experiments/limits/RESULTS.md`, `SYNTHESIS.md`) | A reader cannot quote a fixed bug as current, or the reverse |
| 0.6 | Settle the name if a product is planned ([`naming.md`](../launch/naming.md)) | Decision written down |
| 0.7 | The owner can explain the three bugs, `leaseMs`, and the rule for returned units without notes | Try it on a colleague |

### Step 1: soft launch (one to two weeks of waiting for replies)

Send notes 1, 2, 5 and 6 from [`notes.md`](../launch/notes.md), one at a time, rewritten by hand. Each asks one question that can be answered in a line. Send the question of note 3 as soon as you like; it needs no numbers, and the answer matters for safety.

Goal: **one outside person reads the protocol**, and we learn whether the storage-fencing assumption holds on both hosts.

If someone finds a hole, fix it, add it to the record and to the post, and ask that person before naming them.

### Step 2: evidence (needs the owner's permission: it costs money)

1. Run the ticket sale on deployed Durable Objects, in three or more regions, for a day, with crashes. Publish the raw data and the bill.
2. Benchmark one central counter, a fixed split, a lease library and this, on one trace. Publish the rows we lose.
3. Run every number in the post again on the release commit.

Notes 7 (while the benchmark is designed), 3 and 4 (after it) belong here.

### Step 3: public launch

| Day | What | Where |
|---|---|---|
| 1 | The long post, with the deployed run in it | the owner's site; an ordinary link on Hacker News, **in the owner's own words** |
| 1 | The thread | wherever the owner already posts |
| 1–2 | Be present and answer. Correct the post in place, with a visible note | the thread |
| 3–7 | The short version, or a link, to newsletters and communities whose rules allow it | read each rule first |
| 14 | A follow-up: what readers found, and what we were wrong about | the same site |
| later | Show HN for the runnable prototype, if the owner has made it their own. Talk abstract to one conference | |

Hacker News does not accept generated or AI-edited text, and Show HN refuses "quickly-generated one-offs". The drafts here are generated. They are for facts, not for pasting. Do not ask anybody for votes.

## What to measure

Stars and page views do not answer any open question. These do:

| Signal | Tells us | Good, within 30 days of the public launch |
|---|---|---|
| Outside people who ran it and said so | Whether the quick start works for strangers | 10 |
| New counterexamples or protocol objections from outside | Whether we reached the right readers | 1 or more. **Zero is not a success**: nobody looked |
| Operators who describe one allowance spent in several regions | Whether the problem exists | 5 conversations |
| Of those, a trace that we may replay | Whether it hurts | 1 |
| Answers to the storage-fencing question | Whether the safety argument holds on real hosts | 2 of 2 hosts |
| Corrections to our claims | How honest the text was | Any. Fixed within a day |

The targets are judgments, not forecasts. Count from GitHub issues, replies and referrers. Add no tracking to the package.

**After 30 days:**

- One trace: build the allowance for that operator, and nothing else.
- Conversations, but everybody is content with a central counter or a fixed split: publish that and stop the product line. Keep the simulator and the failure histories.
- Objections to the protocol, but no operators: it is a research result. Write it up as one, or offer the histories to Blood's `pkg/verify`.
- Silence: do not relaunch with a louder title. Go back to step 1 with other people.

## Do not launch yet if

**Stops both steps**

1. There is no licence.
2. The README still says "never oversold", or states "third primitive" as a fact.
3. A counterexample to the units promise is open, on the current code.
4. The owner cannot answer the hard questions personally. The thread will ask how much of this one person understands.

**Stops the public step**

5. It has not run on deployed Durable Objects.
6. There is no comparison with a central counter and a fixed split.
7. A maintainer has told us that a replaced instance *can* still commit. Then the safety argument needs work first.
8. The quick start fails on a clean machine or in CI.
9. Numbers in the post are older than the release commit.
10. The owner is not free for the following 48 hours.

**If the deployed run or the benchmark goes badly,** that does not stop the launch. It changes the post: "Three ways our simulator sold the same ticket twice, and why a fixed split was enough" is a better article than a win nobody believes. What stops the launch is not having the numbers.

**If the owner decides not to spend money on a deployment,** the post can still go out as an essay on the three bugs, with the prototype in one paragraph near the end. Then do not ask people to try the runtime, and do not do a Show HN.

## Risks

| Risk | How likely (judgment) | Answer |
|---|---|---|
| "Akka did this" | near certain | Said in the post before the reader does. See [`faq.md`](../launch/faq.md) 1 and 2 |
| "AI slop, a day old" | very likely | True on age and authorship; both are disclosed. The answer is reproducible failures and the owner's own understanding, not an argument |
| Someone finds a way to oversell | likely | Thank them, publish the history, fix it. The lead was chosen so that this helps |
| A number is quoted without "modelled" | likely | The table carries the sentence next to it. Do not put 796 against 193, or 3,000 against 675, in a title or an image |
| A researcher feels misrepresented | possible | The soft launch gives them the text first |
| Elastic, the company, objects to the name | low now, higher for a product | [`naming.md`](../launch/naming.md) |
| Good reception, no users | likely | It is a valid end. The conditions above say what to do |

## Other plans

`plan/demand.md` existed when this was finished, and is reconciled. It searched public sources, found no confirmed buyer and no public case of the exact problem (C50), and advises a two-week test with operators and no hosted service yet. That supports the lead chosen here. It also suggests that the first conversations go to engineers responsible for tenant credits at companies that pay for third-party tool calls.

`plan/benchmark.md`, `plan/deployment.md`, `plan/allowance.md`, `plan/competitors.md`, `plan/failover.md`, `plan/assurance.md` and `plan/blood.md` were still being written. To reconcile when they arrive:

- **Claims.** Any new result goes into `launch/claims.md` first, with its label, and only then into a text. A benchmark in a simulator does not lift F9 for real hosts.
- **Promises.** If the allowance gets holds, or the runtime gets failover, then F5, F8, FAQ 7, 8 and 12 and the limits in the post change.
