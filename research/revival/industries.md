# How industries handle one hot object

What people did who really had one contended thing: an order book, a balance, a seat map, a game world, an ad budget. 30 entries with quotes and links are in [industries.jsonl](industries.jsonl). Researched on 25 December 2026. Nothing was run.

**The short answer.** Industry split bounded amounts into shares long before this project, and some of it still does. But where links became good enough, or shares kept running dry in the wrong place, several users went back to one pool. The rest set a price on being wrong. We found no case of an industry moving from one pool to shares that lend to each other across regions.

**On agents.** This area gives the claim almost no support. The mean score for what agents unlock is 0.40 out of 3, and half of the entries had no blocker at all. These designs were chosen for distance, risk and money, not to save programming.

## Worth a second look

1. **EBS: one order book in three regions, then given up.** This is the closest industrial relative we found. A currency market kept copies of one book in [London, New York and Tokyo](http://edhoworka.com/wp-content/uploads/m_pubs-QuoteDynamicsHoworkaSchmidt.pdf) for years. In 2022 it moved to engines in two cities, with each product matched [in a single location](https://www.onixs.biz/cme-ebs.html). The trade press gave a reason that applies to us: much of the flow had to find its match in another region anyway.
   *Why now:* no limit moved. It is a warning, and it gives us a number to measure.

2. **The telecom balance with one last owner.** Prepaid charging is escrow in daily use: the network holds a [slice of the balance](https://www.rfc-editor.org/rfc/rfc8506.txt) per session. A [2013 patent](https://patents.google.com/patent/US9930188B2/en) goes further. Several sites share a balance, publish totals, and call slices back when it runs low. At the very end, only the site that expects to run out first may hand out the rest.
   *Why now:* we have a simulator that can compare this rule with ours. We found no proof that anyone uses it.

3. **Shares that need no lending.** DynamoDB began with [fixed shares per partition](https://www.usenix.org/system/files/atc22-elhemali.pdf). They ran dry in one place while the table had room. It now uses one central counter and local tokens that last seconds. Cloudflare's [Waiting Room](https://blog.cloudflare.com/building-waiting-room-on-workers-and-durable-objects/) runs on Durable Objects and splits its slots by the traffic of two minutes ago, so all sites compute the same split.
   *Why now:* both are simpler than borrowing and accept a small overshoot. We should know what our exactness costs next to them.

4. **Shopify's pool of 1,000 rows.** Stock holds take [one row per unit](https://shopify.engineering/scaling-inventory-reservations) from a small pool in front of the ledger. When it runs dry, one buyer refills it and the others wait.
   *Why now:* a limit did move. A newer database feature made this possible where a single row had failed. It is also bad news: one database in one place is enough for a very large seller.

5. **A stated risk for the cut-off copy.** When a bank is down, the card network [decides within limits](https://www.visa.co.cr/dam/VCOM/regional/na/us/about-visa/research/documents/smarter-stip.pdf) that the bank set. Phone networks can let a session continue and settle later.
   *Why now:* our copies can only refuse when cut off with an empty share. Visa's figures show what refusing costs: 67% approved in stand-in, against 93% normally.

## The pattern

**When a share runs dry, five things happen in practice:**

| Answer | Who |
|---|---|
| Ask the centre again | Prepaid charging, chip cards, DynamoDB |
| One refills, the others wait | Shopify |
| Call shares back, then name one owner | The telecom patent |
| Stop, although units sit unused elsewhere | Old DynamoDB, hotel blocks, ad slices that lost contact |
| Go over, and pay for it | Ad platforms, airlines, stand-in limits |

**Who went from shares or copies back to one pool:**

- EBS, from three books to one place per product.
- Airlines that let booking systems [ask them live](https://support.travelport.com/webhelp/GWS/Content/TRANSACTIONHELP/1API_Dev_Notes/AvailabilityontheApolloandGalileoCRSs.pdf) instead of relying on a copied table.
- One bank's [regional trading books](https://www.fx-markets.com/node/1541925), in 1993.
- Hotels, where a vendor now advises [one pool for daily sales](https://roompricegenie.com/shared-inventory-vs-fixed-allocation-for-hotels/).
- US chip cards, which mostly [do not approve offline](https://usa.visa.com/dam/VCOM/download/merchants/visa-minimum-us-online-only-terminal-configuration.pdf).

That better networks caused the airline and card changes is our reading. The sources do not say it.

**Holders of shares hoard.** Phone companies in one California area [forecast a need for 883 blocks of numbers and used 161](https://docs.cpuc.ca.gov/published/Comment_decision/39323-03.htm). Cutting block size from 10,000 to 1,000 spared about [474 million numbers](https://docs.fcc.gov/public/attachments/DOC-303900A1.pdf).

**Games split space, and crowds ignore the split.** EVE Online cannot split a solar system, so it [slows the clock](https://www.eveonline.com/news/view/introducing-time-dilation-tidi) for everyone in it. Star Citizen's first form of server meshing still puts a crowd on one server. SpatialOS found [few paying games](https://www.thenationalnews.com/business/economy/how-softbank-s-big-bet-in-the-gaming-industry-is-falling-flat-1.990663).

**The way back to the centre is what breaks.** Diablo II's regional databases were sound. The global one died from [reconnects and needless writes](https://kotaku.com/fixing-the-diablo-ii-resurrected-servers-sounds-like-a-1847871074).

## What industry does instead of this

| Practice settled on | Could an elastic object replace it? |
|---|---|
| One fast writer with batches (exchanges, TigerBeetle, Uber) | **No** for matching. Perhaps for ledgers, if most entries need no check |
| Queue the entries that need no check, lock the rest (Modern Treasury) | **Partly.** This is merge and exclusive without copies. Copies add only nearness |
| A central balance with timed slices (prepaid, DynamoDB) | **Partly.** We add lending and exactness. Most users have not asked for either |
| A small pool in front of a ledger (Shopify) | **Only if** buyers are far away and the delay matters to them |
| Oversell on purpose (airlines) | **No.** Exactness is not wanted |
| Count, overshoot and refund (ad platforms) | **No.** The error is cheap and the platform pays |
| Limits agreed for outages (cards) | **Not today.** It would need a method class that may go over by a stated amount |
| A queue at the door (Ticketmaster, Waiting Room) | **No** for the queue. Perhaps for the count of free slots |
| Hand the allowance to the one who spends it (UPI Lite) | **No need.** With one spender there is nothing to share |
| Static parts, and the caller tries the next (licence servers) | **Yes,** but few would pay to change it |
| Slow everybody down equally (EVE) | **No.** It is an alternative to copying |
| One owner per thing, passed on at a border (games) | **Partly.** Our handoff is the same idea with better tests |

What is left for an elastic object is narrow: a bounded amount that must never be exceeded, wanted from several regions at once, where a trip to the centre is too slow and the units are interchangeable. We found no industry that has all four and says so.

## What this project should do next

1. **Measure the cross-region share.** For each atlas workload, count the operations that needed units or rows from another region. EBS suggests that copies stop paying when this is high.
2. **Add three controls:** a central counter with short-lived local tokens, the Waiting Room split, and Shopify's pool in one database. Report overshoot, wrong refusals and stranded units for each.
3. **Test the "last owner" rule** in the simulator against recall to the leader. Have someone read the patent before shipping anything like it.
4. **Prototype a priced overshoot.** A separate field, never `quantity`: when cut off, a copy may go over by a stated amount, and the object records the debt. Airlines, ad platforms, card networks and phone networks all chose some form of this, and we do not offer it.
5. **Add two fault schedules:** all copies reconnecting to a returning leader at once, and a second handoff that starts during the first.
6. **Change the interview question.** Ask first: "What does it cost you to go over by one, and to refuse one wrongly?"
7. **Read closely:** the DynamoDB paper (section 4), RFC 8506 (quota pools and failure handling), and the Shopify post.

## What I could not verify

- **EBS's reasons.** CME's website refuses automated reading, so its rules and the trade press article are cited from search extracts, marked `secondary`. When the three-region design began is not confirmed.
- **Use of the telecom patent,** and of the ad spend patent. A patent shows an idea, not a product.
- **Losses.** I found no figures for what phone operators lose by letting sessions continue, or for the cost of overshoot at large ad platforms.
- **Older airline history.** The seat status messages come from one vendor document. I found no good source for Sabre's early design.
- **Vendor numbers.** Visa, Shopify, LMAX, Uber and Ticketmaster report on themselves. Some accounts of Coinbase, Blizzard and Uber are second-hand.
- **Archived copies.** The Second Life and Twitter pages were read from the Internet Archive.
- **Not covered, or too thin for an entry:** BigWorld, HeroEngine, item duplication (Diablo III's gold bug was a coding error, not a race between copies, as far as reports say), bike and car sharing, frequency caps, clearing and netting between banks, home location registers beyond O2, domain names, and how AWS and Azure enforce quotas. Google's documentation only says that a service should [let requests through](https://docs.cloud.google.com/service-infrastructure/docs/rate-limiting) if the quota check is down.
- **How sources are marked.** `abstract` also covers long pages where I read only the relevant part.
