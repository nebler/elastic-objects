# Showcase

One crowd tries to buy 3,000 tickets from two backends at the same moment: an ordinary Durable Object, and an elastic object that copies itself toward the crowd. In the recorded run the elastic object sold all 3,000 to 3,000 different buyers, while the single object had sold 675 and turned away most of the crowd. Neither sold a ticket twice.

- Video: [`demo/showcase/story.mp4`](demo/showcase/story.mp4), [`story.webm`](demo/showcase/story.webm) (90 s, 1080p, real speed)
- Stills: [crowd](demo/showcase/1-crowd.jpg), [copies](demo/showcase/2-copies.jpg), [leader](demo/showcase/3-leader.jpg), [borrowing](demo/showcase/4-borrow.jpg), [sold out](demo/showcase/5-sold-out.jpg), [audit](demo/showcase/6-audit.jpg)

## Run it

```sh
cd demo && npm run showcase
```

Open http://localhost:8788 and click **Play the story**. Ctrl-C stops everything. It needs Node 22 or later and free ports 8787 and 8788.

Before you present:
- Close heavy programs and play it once. If this computer drops requests, the footer says so; start again when it is calmer.
- Use a window at least 1280 px wide. At 1080p the story fits one screen.

## The 90-second version

The captions carry the story, so say less than they do. Times are from the recorded run and move by a few seconds, because each beat waits for the backend.

| time | on screen | say |
|---|---|---|
| 0:00 | Doors open | "Two ways to run the same ticket sale. Every request goes to both. On the left, one Durable Object. On the right, an elastic object. Right now you can't tell them apart." |
| 0:08 | The crowd arrives | "Now everyone shows up. One object can only do so much, so the left side turns away four out of five people." |
| 0:18 | Copies appear | "The right side copies itself to where people are. Each copy holds a few tickets, so it can sell them on the spot." |
| 0:27 | Europe, then Asia | "The crowd follows the sun. One copy, the yellow diamond, hands out the tickets, and it moves to stay near the buyers." |
| 0:53 | South America borrows | "A crowd appears where almost no tickets are. So those copies borrow." |
| 1:02 | The last tickets | "Now the dangerous part. A few tickets left, copies on every continent, all selling at once." |
| 1:15 | The audit | "So did it cheat? Three thousand tickets, three thousand buyers. None sold twice. The code that did this looks like one ordinary object." |

## The 5-minute version

1. **The problem (45 s, before pressing play).** "A Durable Object is one small computer that owns one thing: a chat room, a cart, a sale. It is easy to reason about because there is only one. That is also its limit: one place, about a thousand requests a second. If the thing gets popular, you redesign."
2. **The idea (45 s).** "What if the platform copied it for you? It can, if it knows what each method does. There are three kinds." Show the `TicketSale` definition in `runtime/README.md`:
   - *read*, how many are left: any nearby copy can answer, slightly out of date.
   - *merge*, join the queue: any copy can take it, because the order does not matter. Buying is a merge too: the stock is a `quantity`, and each copy spends tickets it already holds.
   - *exclusive*, add more tickets: only the leader.
3. **Play the story (90 s).** Use the lines above.
4. **Break it (60 s).** Switch to **Break it yourself** and click **Steady**.
   - Force the leader to South America. "I just moved the one part that must be unique, mid-sale."
   - Move the crowd to Asia and double it.
   - Release 500 more tickets. The single object is often too busy to accept them, and the page says so.
   - Click **Audit**. It should still show 0 sold twice.
5. **The honest part (40 s).** Point at the footer. "The requests, refusals and tickets are real. How fast one object is, and how far apart the regions are, is modelled, because this is one laptop. It has not run on real regions yet."

If someone asks "isn't the left side just slow because you made it slow?": yes, its limit is set, and each copy on the right has exactly the same limit. The demo shows that copies can share the work without overselling, not how fast the hardware is.

## What backs each claim

| on screen | source | real or modelled |
|---|---|---|
| requests sent, answered, refused | measured by the load generator over the last 1.5 s | real requests to a Worker on workerd |
| typical wait | median of answered requests, at the client | real clock, but mostly modelled work and distance |
| one object's limit, 50/s | `CPU_MS_PER_OP=20`, the same for the Durable Object and every copy | modelled: about 1,000/s, scaled down 20× |
| distance between regions | latency added to each message, e.g. 150 ms us-east to Asia and back | modelled |
| copies, leader, tickets held, borrowed, taken back | the elastic object's own stats and event log | real protocol state |
| "pausing hand-outs for N ms" | the leader's `leader_move` event | real, including added latency |
| "copies kept selling" | a copy sells from its own share without calling the leader (`copy.serveMerge`) | by design; a copy that runs out during the pause waits |
| tickets sold, buyers, duplicates, oversold | `/api/:mode/audit` on each backend | real |
| "counted twice" | the load generator compares ticket numbers from the replies; shown only if the counts match | real |

Captions only claim what the backend has reported, and the story stops if the backend stops answering. The page also says so if it is connected to the mock backend.

**Measured in the recorded run** (2026-12-24, Apple M4 Pro, 250 requests/s to each side):

| | Durable Object | elastic object |
|---|---|---|
| tickets sold | 675 of 3,000 | 3,000 of 3,000 |
| different buyers | 675 | 3,000 |
| sold twice / beyond the stock | 0 / 0 | 0 / 0 |
| requests answered | 21% | 99.7% |
| requests refused | 13,327 | 52 |
| typical wait | 358 ms | 33 ms |
| dropped by the computer | 0 | 0 |

The elastic object's 52 refusals came when the crowd jumped faster than copies could start. The higher-rate benchmark is in [`demo/RESULTS.md`](demo/RESULTS.md).

**Do not claim:**
- that it runs in production or on real regions;
- a speedup number: capacity here is modelled;
- that the sale in this demo survives a crash. Both sides run in memory here. The runtime can persist (`DURABLE=1`), and on a laptop that slows it well below these rates.

## What to show next

Ranked by how much each would add to this showcase. Effort is a rough guess: small is a new object definition and a page, medium adds a new kind of load or view, large needs runtime work.

| # | idea | method classes | why it would impress | why it might not | effort |
|---|---|---|---|---|---|
| 1 | **Multiplayer canvas**, everyone paints one shared picture | merge (paint a cell), read (view), exclusive (clear, freeze) | The audience takes part from their phones, and copies visibly converge on the same picture | It needs live updates pushed to browsers; two people on one cell need a simple rule (last one wins) | medium |
| 2 | **Rate limiter**, one API key used worldwide | merge (spend from a `quantity`), exclusive (refill, change the limit), read (usage) | Every backend developer has needed one; "1,000 a minute worldwide, checked nearby, never exceeded" is easy to test | Less visual, and something must call a method to refill the budget, because an object has no timer | medium |
| 3 | **Warehouse inventory** | merge (take from a `quantity`), exclusive (restock), read (stock). One object per item, because `each(quantity())` does not exist | Closest to money, and borrowing between places is easy to picture | Looks like ticket sales again; real warehouses hold real goods that cannot be lent | small |
| 4 | **Live auction** | exclusive (bid), read (current price), merge (watchers) | Shows the leader following the bidders, with a real winner | Bids are the hard case: they all go to one leader, so it does not scale. Good for an honest talk about limits | medium |
| 5 | **Global like counter** | merge (like), read (count) | The simplest explanation, a few lines of code | Existing sharded counters already do this, so nobody is surprised | small |
| 6 | **Live poll with a closing time** | merge (vote), read (tally), exclusive (close) | Interactive, and "no vote counted after closing" is a sharp question | Closing correctly needs every copy to stop first, which the runtime does not support | large |

**Build the multiplayer canvas next.** The ticket sale is watched; the canvas is used. It puts *merge* at the centre, the class this showcase barely shows, and it can be judged by eye: both halves of the room see the same picture, or they do not. For an audience of backend developers, build the rate limiter instead.
