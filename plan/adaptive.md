# Can an elastic object be never worse than one central object?

**Nearly, for cost and for the usual wait. Not for the slowest 1% of calls.** With an adaptive policy an object starts as one node and gets copies only when its load can pay for them. Wherever a central object could keep up, the policy cost at most 35% more, mostly under 20%. Its median wait was within 12% of central's, or far better. Its 99th percentile was up to 1.5 times central's when demand moves, and up to 3.3 times when the budget runs out.

All numbers are **simulated** with the real runtime code (assumed: 1 ms CPU per call, 65 to 260 ms between regions). Dollars are **modelled** from list prices, per million requests; a request is one check and one settlement. Tables, charts and code are in `experiments/adaptive/`. The runtime is unchanged; the policy is `adaptive.patch` there.

## How it decides today

Four times a second the leader (the node that orders calls) looks at the call rate of each region, with a memory of about 0.4 s. A region with 10 calls/s gets a copy and loses it after 5 s below half of that. The leader moves if that saves a quarter of the waiting.

- **The memory is too short.** At a steady 10 requests/s for ten minutes it started 11 copies and moved the leader 101 times: $7.43, against $2.31 for central. With the threshold tuned to 2 calls/s, a single call starts a copy: $29 at 0.5 requests/s.
- **One node alone sends, writes and waits the same as central.** But it stays awake for a second after each call: $5.26 against $2.31 at 0.1 requests/s, and nothing extra from 100 requests/s.

## The policy

1. **One node, no timer.** The leader decides when a call arrives.
2. **A copy must pay.** A region gets one if callers there wait for a far leader and all copies cost at most 25% of the central bill. It goes at twice that, after 10 s. Demand is remembered for 10 s.
3. **An account.** Starting, ending or moving a node costs as much as about 60 calls. A quarter of each call's price goes into an account that pays for it. So a policy that is always wrong is about 25% wrong.
4. **A busy node gets help at once**, whatever it costs.
5. **Shares size themselves**: what sells during one borrow, plus a margin for bursts.
6. **Retreat.** When copies want more than half of what is left, they hand their units back and the leader sells the rest.

Callers can say `waits: false`: nobody waits for this answer, so it is no reason for a copy. **Early start** builds on it. The caller starts its work beside the check and stops it if the answer is no (`src/alongside.ts`, public API only).

## Where it lands

Demand spread over five regions; median / 99th percentile of the wait in ms. "Tuned" is the cheaper of two settings chosen by hand.

| requests/s | central | tuned | adaptive | $ central | $ tuned | $ adaptive |
|--:|--:|--:|--:|--:|--:|--:|
| 0.1 | 179 / 371 | 187 / 376 | 195 / 375 | 2.31 | 8.01 | 2.32 |
| 1 | 136 / 256 | 8 / 250 | 132 / 250 | 2.31 | 12.82 | 2.31 |
| 10 | 135 / 255 | 6 / 7 | 115 / 249 | 2.31 | 4.54 | 2.45 |
| 30 | 184 / 372 | 6 / 7 | 6 / 93 | 2.30 | 3.19 | 2.81 |
| 100 | 137 / 251 | 6 / 8 | 6 / 7 | 2.24 | 3.08 | 2.57 |
| 300 | 182 / 373 | 6 / 8 | 6 / 8 | 1.76 | 2.42 | 2.37 |
| 1,000 | 37% turned away | 6 / 9 | 6 / 9 | – | 2.06 | 2.15 |
| 5,000 | 83% turned away | 7 / 562, 2% away | 7 / 762, 3% away | – | 1.92 | 1.72 |

On a second trace, kept back until the policy was frozen, the bill was at most 28% over central.

**With early start nobody waits for the check** while there is budget, and the bill is central's up to 100 requests/s (up to 36% more at 300). A central object with early start does the same up to 300. So below that load, early start is worth more than copies.

## Where it is not within a small margin

- **1 to 20 requests/s, spread.** Tuned answers in 6 to 8 ms, adaptive in 115 to 132. This cannot be closed at this price: an idle copy costs as much as 2.6 calls/s, so four copies on a quarter of the bill need at least 21 requests/s. Below that, pay 2 to 6 times central, or start early.
- **Moving demand, 0.3 to 10 requests/s.** 99th percentile 333 to 372 ms, central 232 to 302. A leader move holds up callers.
- **End of the budget, 10 to 300 requests/s.** 99th percentile 259 to 935 ms, central 233 to 366, tuned 406 to 1,695.
- **A crowd at a quiet object.** 4 to 8 s until the 99th percentile is under 100 ms; tuned 1 to 4 s. Nobody is turned away; central turns away half at 1,500 requests/s.
- **300 requests/s.** 32 to 35% over central, which writes many calls in one row there.

## Hazards of switching

- **Flapping.** Demand that jumps or changes region every 3 to 60 s cost $2.56 to $2.85 (central $2.30, tuned $3.20 to $4.72). The leader never moved.
- **The guarantee held** in 150 runs: 450,000 calls, lost and doubled messages, 3,790 crashes, 1,722 copies started, 574 leader moves. Nothing was oversold and no unit was unaccounted for.
- **It found a defect in today's runtime.** When a copy stops, two of its gossips can overlap. If one is lost, a confirmed write can disappear. Today I found only an unused internal message that leads there. The retreat made it real: 9 of 100 harsh runs had books that did not add up. `two-gossips.patch` fixes it, with a test that fails on today's runtime.
- **Older reads.** A read at a copy can be about half a second old, not about 50 ms.

## Recommendation

1. **Apply `two-gossips.patch` now.** It stands alone.
2. **Document early start** for work that can be stopped. It gains the most at low load and needs no copies. It can overrun the budget by the start of refused work.
3. **Add the adaptive policy as an option; make it the default later.** It cost less than the shipped settings at every load tried. Promise "about the bill of one object, faster when the load pays for it", not "never worse".
4. **Leave the developer one setting**: how much more than central the object may cost (the 25%). No policy can guess what 100 ms are worth.

## Not verified

- No real network, no real bill. The only real-time check ran on a busy laptop: one elastic node took 1 to 4 ms longer than a plain object at the median.
- The patched copy passes typecheck, all 216 simulator tests, the 100-seed stress run under both policies, and the local Durable Object tests. The full mutation run was not done. The stress harness catches two of six new mutants, and did not find the defect above; one direct test each catches the other four.
- The 25%, 10 s and 20 calls per gossip are choices made on one trace. Sensitivity to them was not studied.
- `runtime/CONTRACT.md` and `runtime/README.md` would need the new option, `waits` and the older reads.
