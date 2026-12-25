<!--
Draft for the owner. Not published. Byline: [AUTHOR].
Before publishing:
- An AI agent drafted this text. Rewrite it in your own words, or keep the disclosure at the end. Hacker News does not accept generated text in posts and comments.
- Numbers come from launch/claims.md. Run them again on the release commit.
- Replace the paragraph marked [DEPLOYED] once there is a deployed run.
-->

# Three ways our simulator sold the same ticket twice

Suppose one object holds the tickets for one concert. It handles one request at a time, so it is easy to reason about: if it says 12 tickets are left, 12 are left.

Then the concert gets popular. Cloudflare documents a soft limit of [1,000 requests per second](https://developers.cloudflare.com/durable-objects/platform/limits/) for one Durable Object, and buyers in Singapore wait for a round trip to wherever the object lives. You cannot simply run a second one, because two objects with 12 tickets each will sell 24.

Elastic Objects is a prototype that tries to run several copies anyway. It has never been deployed, and nobody uses it. The ideas behind it are older than most of the tools I use. What may be useful to you is the list of ways it broke, because anyone who hands out stock, quota or credits across machines can fall into the same holes.

## Three kinds of method

Your code sees one object. The runtime may run it as several copies and one leader. For that it has to know what each method does, so you pick one of three kinds.

- A **read** runs on a nearby copy and may be a little out of date. "How many are left?" is a read.
- A **merge** also runs on a nearby copy. It may only make changes that give the same result in any order. "Join the queue" is a merge.
- An **exclusive** runs on the leader, one at a time. "Claim this username" is an exclusive.

If most of your calls are exclusive, copies do not help you. That is the first limit of the design, and there is no way around it.

Buying a ticket looks as if it must be exclusive, since two buyers can want the last one. But most purchases are not about the last ticket.

## Splitting the stock

The trick is old. Databases have called it escrow for decades. In 2015 Balegas and others published [bounded counters](https://arxiv.org/abs/1503.09052), which do this between data centers. You do not copy the number. You hand out pieces of it.

Take ten tickets, numbered 0 to 9:

| | Leader's pool | Berlin | Singapore | Sold |
|---|---|---|---|---|
| Start | 7, 8, 9 | 0, 1, 2, 3 | 4, 5, 6 | |
| Berlin sells three | 7, 8, 9 | 3 | 4, 5, 6 | 0, 1, 2 |
| Singapore sells three | 7, 8, 9 | 3 | | 0, 1, 2, 4, 5, 6 |
| Singapore borrows two | 9 | 3 | 7, 8 | 0, 1, 2, 4, 5, 6 |

In the second and third rows nobody waited for another continent. Berlin and Singapore sold tickets they already held. In the last row Singapore had to ask, and its buyer waited for a round trip.

One rule has to hold after every step: pool, shares, tickets on their way and sold tickets add up to ten, and each ticket is in exactly one of those places. If it holds, you cannot sell eleven.

In code, a quantity is a type of field, and `take` spends from the local share:

```ts
export const TicketSale = defineElastic({
  name: "TicketSale",
  state: { stock: quantity(), sales: log<{ ticketId: number; userId: string }>() },
  create(s, { tickets }: { tickets: number }) { s.stock.put(tickets); },
  methods: ({ read, merge, exclusive }) => ({
    left: read((s) => s.stock.peek()),
    buy: merge((s, { userId }: { userId: string }) => {
      const ticket = s.stock.take(1);
      if (!ticket) return { soldOut: true } as const;
      s.sales.append({ ticketId: ticket.first, userId });
      return { soldOut: false, ticketId: ticket.first } as const;
    }),
    addTickets: exclusive((s, { n }: { n: number }) => s.stock.put(n)),
  }),
});
```

I ran exactly this object in the simulator with 100 tickets and 150 buyers in five regions. It sold 100 different tickets. A `left` call from Europe right after the sale answered 86, because that copy had not heard from the others yet. That is what "a little out of date" means, and why a read must never decide who gets a ticket.

This works for things that are interchangeable. It does nothing for seat 12A.

## How it broke

The rule about the ten tickets is easy to state, and the code broke it three times. All three failures happened in a simulator that can lose or repeat any message and replay the same run from a seed.

**1. A lost reply.** Berlin has gone quiet and returns ticket 3. The leader puts it into the pool and replies. The reply is lost. Berlin sees a failed call, concludes that nothing happened, and puts ticket 3 back into its share. Now it is in two places, and both get sold. With 20% of those replies dropped, the first seed sold 24 tickets twice.

The mistake is to treat "I got no answer" as "it did not happen". Now a returned ticket never goes back into the share. It waits in a separate list with a number, and is sent again until the leader confirms it. The leader applies each number once.

**2. A late duplicate.** That fix had a hole. The leader has to forget old return numbers at some point. A copy of an old message that arrived after that was applied again, and tickets that had been sold went back into the pool. With one gossip message in ten repeated up to two seconds late, 82 units were sold twice in ten runs. Now the leader keeps, for each copy, a number below which everything is old, and that number only goes up.

**3. Minus five.** `addTickets(-5)` followed by `addTickets(5)`. The negative call moved the counter for ticket numbers back, and the next call issued five numbers that were already sold. 25 sales, 20 different tickets, and no fault in the network at all. The tests had never tried a negative amount.

There were many others. The project went through one study of its limits and six reviews, and every one of them found defects. A few that I would check for in any system like this:

- The code added to stop losing data contained the worst bug. A node that failed to start several times could load only part of its log, forget acknowledged calls, and run some of them again.
- During a rolling deploy, a new copy acknowledged writes to a new field, and the old leader threw them away.
- One region that hung, instead of failing, stopped purchases everywhere.
- The last review still found a counter that showed 10 where 5 was right. It took a finished copy, a compaction and a report that arrived after both.

All of these are fixed, each with a test that failed before the fix.

## Can the tests be trusted?

Partly. The final code ran through 250 random histories with crashes, lost and late messages, leader moves and deploys: 271,000 acknowledged calls, and no broken promise. That sounds good until you see the other number. The reviewer then broke six mechanisms on purpose, and the same harness noticed two. The other four are each caught by a test of their own, but only because somebody already knew what to look for.

So the clean runs are evidence. They are not proof, and I expect the next reviewer to find something.

## What the numbers say

This is the demo on one laptop. Requests, refusals and tickets are real. The capacity of an object is a setting, 200 calls per second here, and the distance between regions is added delay.

| Offered per second | One object: answered, refused | Elastic: answered, refused | Sold twice |
|---|---|---|---|
| 200 | 197, 0% | 200, 0% | 0 and 0 |
| 400 | 193, 50% | 400, 0% | 0 and 0 |
| 800 | 193, 75% | 796, 0% | 0 and 0 |

Please do not read this as "four times faster". Eleven copies with a capacity of 200 each have more capacity than one, because we said so. The table shows that the copies shared the work without selling a ticket twice.

The next table comes from the simulator, and is the one I would look at before using anything like this. It is a sale of 5,000 tickets, comparing shares with sending every purchase to the leader:

| Stock left | Shares, median | Leader, median | "Sold out" said too early |
|---|---|---|---|
| more than 10% | 5.7 ms | 94 ms | 0.1% |
| last 1% | 132 ms | 90 ms | 27% |

Shares are good while there is plenty, and worse than one leader when there is not. Near the end, copies spend their time asking each other for the last few tickets, and some buyers are refused although a ticket comes free a moment later. Nobody gets a ticket twice, but some people are told no too soon. Both tables were made before the last fixes, and that second path has changed since.

[DEPLOYED: replace this paragraph with the deployed run.] None of this has run on deployed Durable Objects. I do not know the real latency, the real cost, or what Cloudflare's own evictions do to it.

## Where it stops working

- **Exclusive calls.** At a cost of 1 ms per call, the simulated ceiling is about 1,100 divided by the exclusive share. At 10% exclusive that is about 11,000 calls per second. At 100% it is one object with extra parts.
- **Independent keys.** If your state splits into items that do not share a rule, split it. That is simpler and faster.
- **Losing the leader.** There is no failover. If the leader's region is cut off, copies go on reading, merging and selling what they hold. Exclusive calls fail until it is back.
- **Losing a copy.** Its tickets stay with it, because only its disk knows which ones it sold. By default nobody is told "sold out" until it returns; they get an error. A time limit can end that wait, but those tickets then stay off sale until the copy returns.
- **Time.** An object has no timer. A budget does not refill and a reservation does not expire unless something calls a method.
- **Other rules.** "One per customer" is not a total. A merge that checks it against local data lets the same customer buy in two regions. The types do not catch that. A search tool in the repository finds many such cases, not all.

## Isn't this just Akka?

To a large part, yes. [Akka](https://doc.akka.io/concepts/multi-region.html) already serves reads from regional replicas, can move the primary of an entity to the region that writes, and offers replicated writes with CRDTs. If you run on the JVM, look there first. In its documentation I did not find shares of a limited quantity, or copies that come and go with demand.

The rest has parents too. [Anna](https://github.com/hydro-project/anna) replicates hot keys and merges them with lattices. [CALM](https://arxiv.org/abs/1901.01930) explains which programs need no coordination, which is what separates a merge from an exclusive. CRDTs supply the counters and sets. [MRVs](https://github.com/nuno-faria/mrv) split one hot number inside a database. Shopify [reserves stock](https://shopify.engineering/scaling-inventory-reservations) from a pool of rows in MySQL, in production, which this is not. [ThrottleKit](https://github.com/AmeyaBorkar/throttlekit) claims an exact global limit with leases, for rate limiting.

I did not find one shipped actor API that puts these on a single object. That is a small claim, and it only matters if somebody needs the combination.

## What happens next

I do not know whether anybody does. Cloudflare [estimates](https://blog.cloudflare.com/global-rate-limiting/) that about 99% of the counters in its rate limiting are used from a single data center. For those, one object is right.

The case I want to test is a prepaid allowance: one customer's credits, spent by workers in several regions, where going over costs money. The runtime does not have proper reservations yet. The test is to replay a real trace against four designs: one central counter, a fixed split per region, an existing lease library, and this. If a fixed split is as good, I will say so and stop.

Two things would help:

1. **Break it.** `simulate` gives you five regions in a test file, and a run repeats from its seed. A sequence of calls that sells a ticket twice is the best bug report I could get.
2. **If one allowance of yours is spent in several regions,** tell me what you do today and where it hurts. "A fixed split is fine" is a useful answer.

The code, the contract and the findings of each round are at [github.com/nebler/elastic-objects](https://github.com/nebler/elastic-objects).

*How this was made: AI agents wrote the code, the tests and the reviews, in about a day of commits, with one person directing them. Some agents built while others tried to break the result. They share blind spots, and nobody outside the project has reviewed the runtime. An agent also drafted this post.*
