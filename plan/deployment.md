# First deployment: runbook

Goal: replace "it has never run on real Durable Objects" with measured numbers. As of 25 December 2026 **nothing has been deployed**. The code is in [`deploy/`](../deploy/README.md) and has been rehearsed on local workerd.

**To go ahead with stage 1, a person runs this in a terminal, from a clean checkout:**

```sh
cd deploy/worker && npm ci && cd ../.. && node deploy/run.mjs smoke
```

It asks for approval, deploys, measures for about 10 minutes, writes the results and deletes everything it made. At its hard cap it costs **$0.21** at list price (estimate).

## Before you start

| Need | State |
|---|---|
| Workers Paid plan, [$5 a month](https://developers.cloudflare.com/workers/platform/pricing/) | **Please check** (dashboard, Workers & Pages, Plans). Not visible to the current login. A Free plan does not work: 10 ms of CPU per request stops a load generator, and 100,000 requests and rows a day stop stage 2 |
| Wrangler login | Present on this machine, with permission to write Workers |
| A `workers.dev` subdomain | Not checked. If there is none, the first deploy fails and is torn down |
| Free names `eo-lab`, `eo-lab-gen-*` | Free on 25 December (read-only query). The run checks again, and refuses if a Worker with such a name exists |
| No uncommitted changes in `runtime/src` or `deploy/` | Enforced, so that each result names a commit |

No other account is needed.

## Where the load comes from

Requests from one laptop would measure the laptop's distance to Cloudflare. The load therefore comes from five Workers with the same code, each pinned near a cloud region by a [placement hint](https://developers.cloudflare.com/workers/configuration/placement/) (`"placement": { "region": "aws:eu-central-1" }`, [announced in January 2026](https://developers.cloudflare.com/changelog/post/2026-01-22-explicit-placement-hints/index.md)). Each calls the Durable Objects directly, as an application's front Worker would. The first step checks where each one really runs, and stops the run if more than two are elsewhere.

| Way | Cost | Decision |
|---|---|---|
| **Five Workers with placement hints** | One Worker request per 25 s of load | **Chosen.** Same account, real front-end path |
| Smart Placement | The same | No. It chooses the place itself, after up to 15 minutes of traffic from several places |
| Durable Objects with location hints as generators | Duration while they run | Fallback if placement hints are not honoured. No South America |
| [Cloudflare Containers](https://developers.cloudflare.com/containers/pricing/) | From $0.00002 per vCPU-second, paid plan | No. The pricing page gives no way to choose a place |
| Vercel Functions | Not examined | Possible: the CLI is logged in on this machine. It would add a real distance between client and Worker |
| Other clouds' free tiers | A new account each | Not needed |

What this leaves out is the last mile: a user's own distance to the Worker.

## What is measured

| Claim or assumption today | Measurement | Stage |
|---|---|---|
| A region is a location hint | Data centre of every probe, leader and copy, against its hint | 1 |
| The RTT table in `runtime/src/core/regions.ts` | 5×5, Worker to object and object to object | 1 |
| A commit takes 2 ms | `put` then `sync()`, 300 bytes and 20 kB, in each region | 1 |
| Calls to Durable Objects are not held back by the limit of [six connections](https://developers.cloudflare.com/workers/platform/limits/), which the docs leave open | 24 naps of 250 ms from one request | 1 |
| Reads and merges are local; exclusive calls pay one round trip | p50 and p99 per region and method, from when a call was sent and from when it was due | 1 |
| A leader move pauses for about one round trip | Longest silence in a stream of 20 exclusive calls/s, at each forced move under load | 1 |
| Nothing is oversold, nothing acknowledged is lost | Audit against what callers were told: every acknowledged ticket id, joins, cents | 1 |
| An idle object sleeps | Memory is gone after 45 s (stage 1) or 180 s. A sleeping object [is not billed for duration](https://developers.cloudflare.com/durable-objects/platform/pricing/) | 1 |
| Cold start | First call after creation, first call after sleep, next call | 1 |
| One object takes [about 1,000 requests/s](https://developers.cloudflare.com/durable-objects/platform/limits/) | Steps up to 2,000/s (8,000/s in stage 3): plain object with and without a write, elastic read, merge, exclusive | 2 |
| Overload is refused with `ran: "no"` | Error codes at those steps | 2 |
| A rolling deploy loses nothing | v2 adds a field and a method in the middle of the sale. Awake objects stay on v1 for up to 60 s ([deferred update](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)). The build of every node is recorded | 2 |
| Crashes lose nothing | 30 injected aborts of leader and copies under load | 3 |

**Output.** `deploy/results/<stage>-<date>.json` and the same as Markdown tables, headed "measured on deployed Cloudflare", with date and commit. `node deploy/scripts/report.mjs <file>.json` prints the tables again. Move numbers into the docs with that label. The files hold no account id, address or token.

**How to read them.** The data centre comes from Cloudflare's trace page, which is not a documented API for this. Clocks in Workers have whole milliseconds and advance only on I/O, so means of many calls say more than one call below 5 ms. Percentiles are good to 5%.

## Cost

Estimates: the caps below times list prices of 25 December 2026 ([Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)). They use twice the messages and rows per call that the simulator shows. `node deploy/run.mjs plan` prints the table.

|  | smoke | standard | stress |
|---|---|---|---|
| Cap: calls to objects | 60,000 | 1,200,000 | 3,000,000 |
| Cap: minutes | 15 | 60 | 75 |
| Objects awake (assumed) | 25 | 35 | 45 |
| Worker requests | 5,000 | 5,000 | 5,000 |
| Worker CPU, ms | 60,000 | 1,200,000 | 3,000,000 |
| Durable Object requests | 195,000 | 3,252,000 | 7,905,000 |
| Duration, GB-s | 2,880 | 16,128 | 25,920 |
| Rows written | 144,900 | 2,545,200 | 6,250,500 |
| $ Worker requests | 0.002 | 0.002 | 0.002 |
| $ Worker CPU | 0.001 | 0.024 | 0.060 |
| $ Durable Object requests | 0.029 | 0.488 | 1.186 |
| $ Durable Object duration | 0.036 | 0.202 | 0.324 |
| $ Rows written | 0.145 | 2.545 | 6.250 |
| $ Rows read | 0.000 | 0.000 | 0.000 |
| **$ total at list price** | **0.21** | **3.26** | **7.82** |
| Share of the largest monthly allowance used | 20% | 325% | 791% |

- Below 100%, the plan's monthly allowance covers the run, if nothing else has used it. That is so for stage 1 and not for the others.
- [Workers have no egress charge](https://developers.cloudflare.com/workers/platform/pricing/). Logs are off, because they are billed.
- One full pass of all three stages: at most about **$12**, plus the plan.

### What stops a bill

1. **Nothing runs unarmed.** Every route but `/health` needs a random 256-bit token. Routes that touch an object also need the guard, a Durable Object that grants calls from a budget, to be armed.
2. **The budget and the time limit are on the server** (table above). A generator asks for permission about once a second, and stops within two seconds of a refusal.
3. **Dead man's switch.** When the time is up, the guard's alarm destroys every object, also if your laptop is asleep.
4. **Each generator request** is limited to 9,000 calls and 30 s, and each arming to 60 objects.
5. **Teardown** runs at the end, after an error and on Ctrl-C.

If all of that failed and 45 objects stayed awake for a month, it would cost about $210 (arithmetic: $187 duration, $23 alarm rows). I know of no hard spending limit for Workers, so also set a billing notification in the dashboard.

## Stages

Every stage: `node deploy/run.mjs <stage>`, then type its name. Add `--keep` to leave the Workers in place, disarmed.

**Stops by itself, in all stages:** more than 5% of calls fail in a quiet step, or 30% while the leader moves, code is deployed or objects crash; more than two generators are in the wrong region; the budget or the time is used up. A failed audit does not stop the run, but the result is `NOT PASSED`.

**Stop it yourself:** Ctrl-C. It tears down. If the terminal is gone: `node deploy/run.mjs teardown`. If the laptop is gone: delete the six `eo-lab*` Workers in the dashboard, generators first.

### Stage 0: dry run. Done

```sh
node deploy/run.mjs dry-run
node deploy/run.mjs local
node deploy/run.mjs local smoke --one-process
```

Results of the last rehearsal, on local workerd on a busy laptop with runtime commit `aca7409`. **None of these numbers says anything about Cloudflare.**

| Run | Checks | Content |
|---|---|---|
| [`local-rehearsal.md`](../deploy/results/local-rehearsal.md) | 35 of 35 | Every step of all stages, small. The us-east generator ran in a second process and reached the objects through its cross-script binding |
| [`local-rehearsal-of-smoke-one-process.md`](../deploy/results/local-rehearsal-of-smoke-one-process.md) | 29 of 29 | Exactly the steps and load of stage 1. The 5 further checks of stage 1 are about where the generators run |

The rehearsals found two faults in the lab, both fixed: generators threw away most of their granted calls, which would have stopped stage 1 half-way, and a generator with many lanes took an empty lease for a refusal.

**Watch this in stage 1.** In the first rehearsal, 6 of 464 calls hung for 10 s while the first copies started, and ended as `timeout`, `ran: "unknown"`. The books were still right. All came from the second process, whose calls also stalled for seconds in later runs while those of the main process did not. That points to the local link between two `wrangler dev` processes, but it is not proven. Stage 1 reports errors during the first 10 s separately.

**Not rehearsed:** the real `wrangler deploy` and `delete` (their order and failures are tested against a fake), placement, and the deploy of v2 while load runs. Locally the one process restarts whole, so mixed versions cannot occur.

### Stage 1: smoke test

`node deploy/run.mjs smoke`. About 10 minutes, 15 at most.

- **Expected:** six lines `deployed eo-lab…`, the steps with `ok` lines, `PASSED. 34 of 34 checks`, six lines `deleted`.
- **Likely surprise:** the `sa` object is not in South America. Cloudflare [says so](https://developers.cloudflare.com/durable-objects/reference/data-location/). It is reported and does not fail the run.
- **Go on to stage 2 if** every check passed, the generators are in their regions, and no step has unexplained errors.
- **Cleanup:** automatic. `node deploy/run.mjs status` must say that nothing is deployed.

### Stage 2: standard run

`node deploy/run.mjs standard`. About 25 minutes, 60 at most, up to $3.26.

- **Expected:** as before, plus a table in which nodes change from v1 to v2 one after the other, and the ceiling of one object.
- **Go on if** the audit after the deploy is consistent and the check "mixed versions were seen" passed. If it did not, the skew was not tested: run again.
- To see what idle objects cost, wait a day after a run with `--keep` and look at the metrics of the Durable Object namespaces in the dashboard. The kill at the end destroys the objects, so this shows the floor of an abandoned lab and not of live idle objects.

### Stage 3: stress and failures

`node deploy/run.mjs stress`. About 30 minutes, 75 at most, up to $7.82. It adds 30 crashes, a leader move to `sa` and up to 8,000 calls/s on one object. Errors at the ceiling are the point of that step. Wrong books afterwards are not.

## What could go wrong

| Risk | Effect | What is done |
|---|---|---|
| The runtime has a bug that only real distances show | Wrong or lost data in a test object | That is what the run is for. No real data is involved |
| `sam` places objects in North America | `sa` callers gain nothing from a copy | Measured. [Patch](../deploy/patches/README.md): `hostRegions` |
| No load signal without the modelled CPU | A busy region never gets a second copy, so one copy per region is the ceiling | Known. Same patch: `virtualCpu: false`. Do not quote in-region scaling without it |
| Placement hints are not exact | Latency from the wrong place | Checked first |
| A generator is the bottleneck | A false ceiling | The share of planned calls that was sent is reported, and latency from when each call was due |
| The laptop's connection drops during a request | Acknowledgements unknown | Counted as lost. The audit then checks only that nothing acknowledged is missing |
| The leaked token | Somebody spends the budget | Only the budget, until the time is up. Teardown deletes the token |

## What this cannot test

| Not tested | Nearest thing |
|---|---|
| Loss of a region, or a partition between regions | We cannot cut Cloudflare's network. The fault flag of the simulator drops messages by region. On real infrastructure, a build whose `Net.call` refuses one region would be close. Not built |
| Loss of an object's storage | Not possible to cause without deleting the object. No recovery exists |
| Cloudflare moving an object by itself | Wait. The data centre of each node is in every topology snapshot |
| Many tenants, or thousands of objects | A separate test, after stage 3 |
| Behaviour over weeks | A separate test with one real user |
