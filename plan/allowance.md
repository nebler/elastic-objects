# The allowance: one prepaid balance, spent in several regions

A prototype is in [`products/allowance/`](../products/allowance/README.md). It ran in the simulator, in local workerd, and behind a real LiteLLM proxy with a fake model server. Nothing is deployed, no provider was called, and no operator has seen it.

## What it is

A gateway asks before each model call: *may this cost up to $0.0075?* The answer comes from the caller's own region. If it is yes, the money is set aside. After the call the gateway reports the real cost, and the rest comes back.

### What it guarantees

> **Total charged ≤ money put in + what calls cost beyond their own reservation.**

- **If every reservation is a true upper bound, the overshoot is zero**, with any number of callers, in any number of regions.
- **If a call costs more than it reserved**, the excess is taken from what is left. What cannot be paid becomes debt, on the receipt and to the unit. New holds are refused once a region hears of the debt, and new money pays it first. So the worst case is the sum of the excesses, one per call.
- **A caller that dies costs its full reservation.** Nobody knows if the provider billed the call, so the hold expires as charged. A late report corrects it, once.
- **Closing a hold twice changes nothing.** Settle, release and expiry compete at one leader, and one wins.
- **The receipts add up.** Free + held + charged + lapsed = put in + debt, and every hold has one numbered receipt.

The argument: units taken never exceed units put ([contract](../runtime/CONTRACT.md), "Quantity"), a hold is a take, and only the leader gives units back, once per hold.

### What it does not

- **It does not bound the provider's invoice.** It bounds what the gateway authorized. A call that bypasses the gateway, a wrong price, or a stream that runs on after the client left is outside it.
- **It does not stop a call from being made twice.** It makes sure that both attempts are paid for.
- **A refusal can be early.** Near the end, small amounts sit in other regions. See the numbers.
- **It does not survive the loss of a region's storage**, and has no failover. While the leader is down, regions spend the share that they have. A region that is cut off keeps its share, and others may then hear `unavailable` instead of `exhausted`.
- **It is not a sliding window.** Refills are fixed windows. Two full windows can meet at the edge.
- **It cannot lower or freeze a balance yet.**

### Attempt receipts, dispatch fencing, uncertain charges

[`competitors.md`](competitors.md) names three things that a prepaid dollar ceiling needs.

| | Has | Lacks |
|---|---|---|
| **Durable receipt per attempt** | The hold is on disk in its region before `reserve` answers. It has a unique id, and its receipt keeps the amount, cost, region and times. A repeated settle finds it until it is exported and at least 10 minutes old | It records *reserved* and *settled*, not *sent*. After a gateway crash nobody can tell a call that was never sent from one whose answer was lost |
| **Dispatch fencing** | No durable hold, no call: the client and the LiteLLM hook wait for the answer. A caller that stalls past its expiry is still covered, because expiry frees nothing | No "sent" claim that only one process can win. If two processes are given the same hold, both can send. With `onExpire: "refund"` a stalled caller is not covered |
| **Uncertain charges** | Assumed charged. Expiry, a lost connection and a timeout cost the full hold. An attempt that LiteLLM makes after a doubtful one gets a hold of its own | No lookup at the provider. A correction needs somebody to send a late settle |

`onExpire: "refund"` gives the money back at expiry. It suits request counts and tokens per minute. For dollars it breaks the guarantee, so it is off by default.

## Against the alternatives

**If one central check is fast enough, use one.** Anything below does the accounting with fewer moving parts. From [`competitors.md`](competitors.md), read there from source and docs; none was run against this prototype.

| | Good at | Here instead |
|---|---|---|
| **Tollgate** | A working gateway. Checks all scopes in one atomic step, charges in full when metering fails | It asks one shared store. Several scopes here are separate objects, so a refusal by one briefly holds money in the others |
| **Convex AI Budget** | Budgets across dimensions in one transaction, request receipts, late charges | One deployment. Expiry there frees the hold; here it charges it |
| **TigerBeetle** | The best ledger: pending, post, void, immutable transfers, replicated | Every reservation waits for the cluster. It also survives a lost machine, and this does not |
| **LiteLLM strict mode** | Atomic holds for keys, teams and organizations, prices, no extra service | One Redis for all regions, or a budget per region. [Agent session budgets take no hold](https://docs.litellm.ai/docs/proxy/budget_reservation) |

What is left is narrow: **a new call is admitted in-region, from one shared balance.** Rate limiters are not the comparison. Two failures found in ThrottleKit's `federate()` are regression tests here: ten callers for one unit, and a grant whose acknowledgement is lost.

## Numbers

**Time to a decision, simulated.** 40 reservations a second in each of five regions, 60 s, 3 seeds, p50 / p99 in ms. The round trips, 1 ms of CPU and 2 ms per commit are assumptions. "Central" is one atomic reservation on the same runtime, at one leader in us-east.

| | us-east | us-west | eu | asia | sa | last tenth of the money | refusals | storage rows per call |
|---|---|---|---|---|---|---|---|---|
| central | 6 / 9 | 85 / 99 | 104 / 121 | 191 / 224 | 154 / 180 | 105 / 222 | 104 / 220 | 1.7–2.6 |
| allowance | 5 / 6 | 5 / 6 | 6 / 6 | 6 / 6 | 6 / 6 | 12 / 710 | 191 / 677 | 2.1–2.4 |

The regional columns are with enough money, the last tenth and the refusals with money for about half the calls. Both then spent the whole budget. By the callers' view, 4.2% (central) and 4.5% (allowance) of all requests were refused although the free money would have covered them.

- The local decision saves 80 to 185 ms at the median outside us-east. A model call often takes seconds, so ask the operator if that matters.
- **The end is worse than central at p99.** Regions then look for the last money in each other's shares.

**Overspend, simulated.** 200 callers in five regions, $1.00, $0.02 per call, calls of 1 to 3 s, 5 seeds. Check-then-record spent more than $3 in each run, also when the check counts the call's own estimate. The allowance spent between $0.90 and $1.00. With two calls of $0.75 the old way spends $1.50, as in [LiteLLM #34732](https://github.com/BerriAI/litellm/issues/34732).

**Faults, simulated.** 100 random runs with 2,599 crashes, 3% of messages lost, leader moves, top-ups and refills, and callers who died, repeated, came late or cost more than they said. 8,548 holds: every one had a receipt with the right charge, and every run balanced to the unit. Six deliberate bugs in the object were each caught by a test, one of them only after I improved the test.

**Local workerd, measured.** 100 callers got money for at most 40 calls, and the books matched the provider's bill. With every object restarted every 400 ms, every call that was made was in the books.

**LiteLLM 1.115.1, measured on one busy laptop, no injected latency.** 60 calls at once, money for 10: 10 answered, 50 refused with 402, the provider billed 10,050 micro-dollars and the allowance charged 10,050. A provider that billed and then dropped the connection was tried twice; it billed 1,610, and the allowance charged 2,032. The hook took the median request from 43 to 94 ms. That is local HTTP and `wrangler dev`, so it says little about a real network.

## The API

Every call is a `POST` with JSON and a bearer token. Amounts are whole micro-dollars. `x-allowance-region` says where the caller is.

| Path | Body | Answer |
|---|---|---|
| `/v1/create` | `allowance, amount, refill?, onExpire?, maxTtlMs?` | `{ created }`. Safe to repeat |
| `/v1/reserve` | `allowance` (one id or up to 8), `call, amount, ttlMs?, meta?` | 200 `{ granted: true, hold, expiresAt }`; 402 `exhausted`, `in_debt`, `not_found`; 503 `unavailable`, `unknown` |
| `/v1/settle` | `hold, used` | `{ settled, charge, uncovered, problems }` |
| `/v1/release` | `hold` | the same. Only if the call was certainly not billed |
| `/v1/balance` | `allowance` | free, held, charged, debt. May lag |
| `/v1/topup` | `allowance, ref, amount` | `{ added }`. Once per `ref`, for ever |
| `/v1/entries`, `/v1/forget` | `allowance, after` / `through` | receipts in order; then drop those you stored |

- **On 402 or 503, do not call the model.** After `unknown` a hold may exist. It is released in the background, or expires.
- **A second attempt at the provider is a new `reserve`.** It may be billed again.
- **Settle in the background.** It is a round trip to the leader, and is safe to repeat.

**Refills** are `{ everyMs }` or `{ every: "month" }`. A new period raises what is free to the limit. Change from the old period does not come back. No cron is needed: the next settle, or the first caller who is refused, starts the period. It works while a region is unreachable, unlike the recipe in the runtime's README, because regions only ever take: what the leader believes to be free is never too low.

**Several levels** (organization, team, key, session) are one object each, and `reserve` takes a list. Each cap holds by itself. What breaks:

- A gateway that dies between the levels leaves holds that are charged at expiry.
- When one level refuses, the others hold the money for a moment, so a neighbour can be refused too early.
- A call writes rows at every level.

One object with several quantities would be atomic, but its fields are fixed in code, so teams cannot be added.

## Putting it into LiteLLM

1. Put `allowance_hook.py` beside `config.yaml`, and add `callbacks: allowance_hook.allowance` under `litellm_settings`.
2. Set `ALLOWANCE_URL`, `ALLOWANCE_TOKEN` and `ALLOWANCE_REGION` in each region.
3. Create the allowance, and name it in the key's metadata: `{"allowance": ["org:acme", "team:search"]}`. A key without it is left alone.

| LiteLLM hook | What it does here |
|---|---|
| `async_pre_call_hook` | Reserves LiteLLM's own maximum estimate. Refuses with 402 or 503. A request without a known maximum gets 400 |
| `async_post_call_failure_deployment_hook` | Decides whether the failed attempt may have been billed |
| `async_pre_call_deployment_hook` | Gives the next attempt its own hold if so |
| `async_log_success_event` | Settles the real cost, also after a stream |
| `async_post_call_failure_hook` | Releases, or settles in full if in doubt |

Limits: chat completions only. The estimate comes from a LiteLLM function that is not a public API. A 5xx counts as billed, so a provider outage drains the balance; an operator will want to choose. A client that leaves in mid-stream was not tested. LiteLLM's virtual keys need PostgreSQL, so the test uses a stand-in for them.

**Other gateways.** I found no documented hook before the call in Cloudflare AI Gateway ([policies](https://developers.cloudflare.com/ai-gateway/features/policies/): "Budgets can be exceeded slightly", "Failures allow traffic") or [OpenRouter](https://openrouter.ai/docs/api-reference/limits), and did not look for one in Vercel's. There the check goes in front, in your own Worker or [AI SDK middleware](https://ai-sdk.dev/docs/ai-sdk-core/middleware), with `guarded()`. I built no adapter for them.

## What the runtime lacks, by how much it hurts

1. **No field that regions add to and the leader can delete by key.** Holds need exactly that. The workaround is 32 logs, and one old hold keeps later ones on record.
2. **All state goes to every copy.** Receipts are needed only at the leader, but each is sent to all regions. An exporter has to run.
3. **No failover, and no way to seal a lost region.** Its share is gone until it returns.
4. **No quantity per key** (`each(quantity)`), and no transaction across objects. This is why levels are separate objects.
5. **About 1,000 new keys a second per object.** Every reservation uses one. Settles all go to one leader too; the object accepts batches of 200, but the HTTP API does not use them yet.
6. **No timers.** It hurts less than expected: a sweep frees nothing under `charge`, and refills run on demand.
7. **`take` is all or nothing, up to 1,000,000 units.** Larger holds are several takes, and debt cannot use up a smaller rest.
8. Small things: `create` has no clock, the typed client hides whether an answer was a replay, `typicalTake` is fixed per definition, and a method cannot take what it has just put.

## Two weeks to a design partner

The aim is one operator's answer to one question: *does a central hold hurt you?* Contact with anyone needs the user's word first.

| Days | Work | Stop if |
|---|---|---|
| 1–2 | A deployed copy in the user's own account, fake provider only. Real latency in three regions | A decision in-region is not at least 5 times faster than central at p95 |
| 3–4 | Freeze, lower a cap, batch settles, an exporter for receipts | |
| 5–6 | A durable "sent" mark, and a choice for 5xx. Client disconnects and other endpoints in the LiteLLM hook | |
| 7–8 | Shadow mode: reserve and settle beside the gateway's own budget, never refuse | |
| 9–10 | Replay an operator's trace (times, region, maximum, cost; no prompts), or a synthetic one. Compare a central hold and a fixed split | A central hold or a fixed split meets the operator's targets |
| 11–14 | Shadow run on one key, with a daily comparison against the provider's usage export | The books and the export differ for a reason we cannot name |

## Three demos for a gateway maintainer

1. **"Your bug, then not."** Two calls of $0.75 against $1.00, then 200 callers, on their proxy. Beside it the provider's bill. Works today, with a fake provider.
2. **"Pull the plug."** The provider bills and the answer is lost; the gateway retries; a region restarts. Then one page that shows where every micro-dollar is, including those nobody can be sure of. Works today, without the page.
3. **"Ask from Singapore."** The same key in three regions, with a clock on the decision, next to one Redis in Virginia, down to the last dollar, where we are slower. Needs a deployment.
