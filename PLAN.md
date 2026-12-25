# How to push this: the prioritised plan

Written 2026-12-26 from nine parallel studies. Each line below points at the file with the evidence. Numbers are simulated unless marked.

## Where we are, in four sentences

The primitive works in simulation and on a local Cloudflare runtime, and it has never overspent or oversold in a finished test. It has never run on real Durable Objects. The product we planned to lead with, a spending allowance for LLM gateways, lost its own benchmark to a much simpler design. Nobody has said they would use or pay for any of it.

## What the nine studies found

| Study | Finding | File |
|---|---|---|
| Benchmark | For metering LLM calls, one central object that starts the model call while it checks the budget beats us: no added wait at the median and 40–50% cheaper. We only win above about 500 requests/s on one budget, or when demand moves between regions on a tight budget. Our shipped defaults are badly tuned (slowest requests 489 ms, against 7 ms tuned). | `plan/benchmark.md` |
| Demand | Spending controls are a real pain (56 public reports). Demand for a multi-region prepaid allowance is unproven. 32 public routes to people who have the problem. | `plan/demand.md` |
| Competitors | ThrottleKit's multi-region mode lets requests through past its limit (reproduced: 1,000 of 1,000 against a limit of 100). The strong alternatives are ledgers (Tollgate, Convex AI Budget, TigerBeetle), not rate limiters. | `plan/competitors.md` |
| Product prototype | Reserve / settle / release with expiring holds works behind a real LiteLLM proxy. Approves in 5–6 ms in every region; never overspent. Slow near the end of a budget, and a provider outage drains the balance. | `plan/allowance.md` |
| Deployment | A real Cloudflare test is one command, about 10 minutes, at most $0.21 (estimate). Needs the Workers Paid plan. Nothing is deployed. | `plan/deployment.md` |
| Failover | Keeping the leader's log in three "vault" objects in three regions brings exact operations back about 4 s after the leader's region is cut off (today: never). Cost: exact operations go from 5 to 117 ms. | `plan/failover.md` |
| Blood | Blood's model checker finds all 20 planted defects, including our real past bugs, and compiles to a 16.6 KB module that judges the TypeScript runtime's runs. Method classes work as a 70-line Blood library today. | `plan/blood.md` |
| Assurance | The stress harness now catches 91% of planted bugs by itself (was 43%). Nine more real defects found and fixed. | `plan/assurance.md` |
| Launch | Lead with the bug record, not the big claim. The README overclaims, there is no licence file, the docs site is not live, and the name clashes with Elastic's trademark rules. | `plan/launch.md`, `launch/` |

## The plan, in priority order

### 1. Run it on real Cloudflare (this week; about $0.21 and 10 minutes)
Every number we have is simulated or local. One real run replaces the weakest sentence in the project ("never deployed") and tells us whether the storage and latency assumptions hold. Only the owner can start it:

```
cd deploy/worker && npm ci && cd ../.. && node deploy/run.mjs smoke
```

Then the standard run (capped at $3.26). If real storage writes are much slower than the assumed 2 ms, items 3 and 5 change.

### 2. Stop overclaiming (this week; a few hours)
- Add a licence file (the owner must choose it).
- Replace the README with the corrected draft in `launch/proposed/README.md`.
- Ship the tuned defaults the benchmark found.
- Put the docs site online (needs the owner's go-ahead).
- Decide the name. "Elastic" is a trademark risk; `launch/naming.md` has alternatives.

### 3. Find out who actually needs this (two weeks)
The benchmark says typical LLM gateways do not: a central check is simpler, cheaper and fast enough. The primitive wins in two places, and the interviews should look for exactly those people:
- one object taking hundreds of requests a second (flash sales, ticket drops, live events, game economies);
- a tight shared budget whose demand moves between regions.

Use the script and lead list in `plan/demand.md`. Bar to continue as a product: three organisations with the problem, two design partners, one written commitment. If the bar is missed, this stays a research project, which is still worth publishing (item 4).

Do not build more of the gateway allowance until an operator shows a workload where a central check is too slow.

### 4. Tell a few experts, with the honest story (after 1 and 2)
Lead with the method and the bug record: a distributed primitive, three adversarial review rounds, a model checker and a mutation campaign, and every defect listed. Send the drafts in `launch/notes.md` to a handful of people first: the Blood maintainers (the checker result is directly relevant to them; draft issue in `plan/blood.md`), Rivet, and two or three researchers. The benchmark that says "a central object is usually enough" belongs in the post: it is the most useful thing we learned and it buys trust.

Hacker News does not allow generated text, so the owner writes that post personally.

### 5. Close the two technical holes a serious user will ask about (two to four weeks, after 3 says go)
- **Failover.** Merge the vault design from `experiments/failover/` (it conflicts with the current code in two places). First fence create, reset and destroy in the vaults.
- **Uncertain charges.** Record "the call was sent" before sending, so a lost reply does not have to be charged in full.

### 6. Make the tests see what they cannot see today (ongoing)
- Run the Blood oracle and the reference-model checker against the real deployment (a Jepsen-style run).
- Keep the mutation run and the stress harness in CI.

### 7. The film (when memory allows; needed for a public launch, not for item 4)
Two cuts are paused with sources saved. Render one at a time.

## What would change this plan

- **The real deployment disagrees with the simulation** (storage or latency far worse): fix the model before anything else.
- **Interviews find a gateway operator with a hot or moving budget:** the allowance product comes back, with that operator's traffic as the benchmark.
- **Interviews find nobody:** stop product work; publish the primitive, the checker and the bug record as research.

## Decisions only the owner can make

1. Run the real Cloudflare test (item 1).
2. The licence.
3. The name.
4. Putting the docs site online.
5. Whether to contact anyone on the lead list, and who.
