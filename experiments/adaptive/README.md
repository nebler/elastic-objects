# An object that decides by itself when to have copies

Question: can an elastic object be made never materially worse than one central object, so that a developer does not have to choose?

Short answer: nearly, for cost and for the median wait. Not for the slowest 1% of calls. The findings and the recommendation are in `plan/adaptive.md`. This file has the full tables and says how to run everything.

Nothing here changes the runtime. The policy is a patch, `adaptive.patch`, that is tested on a copy outside the checkout. A second, small patch, `two-gossips.patch`, fixes a defect of today's runtime that this work found.

## Words

- **Central**: one plain object in one region. It is the baseline "A" in `experiments/allowance-bench`.
- **Leader**: the one node of an elastic object that orders calls and holds the units that nobody has borrowed. **Copy**: another node, in another region, that sells from a borrowed share.
- **Request**: one budget check (`reserve`) and one settlement (`settle`), so two calls. "req/s" counts requests on one object.
- **Tuned** (E\*): elastic with settings chosen by hand for this load. Two settings were run; the tables show the cheaper one that serves as much. **Shipped** (E): the defaults.
- **Adaptive** (X): `policy: "adaptive"` from the patch, with the settlement marked `waits: false`. **Early start** (X+): the caller also starts its work beside the check (`src/alongside.ts`).
- **p50 / p99**: the wait that half, or 99%, of the admitted callers stay under. In milliseconds.
- **$**: dollars per million requests.

## What is measured, simulated and modelled

- *Simulated*: every latency, message and row count below, unless it says measured. The simulator runs the real runtime code on a virtual clock. It assumes 1 ms of CPU per call, 2 ms per storage commit, 65 to 260 ms between regions. So one node takes about 1,000 calls/s, or 500 req/s.
- *Modelled*: every dollar. List prices of Durable Objects: $0.15 per million requests, $1 per million rows written, $12.50 per million GB-s at 128 MB. Free tiers, Worker invocations and egress are left out.
- *Measured*: only the table "Local Durable Objects".

Demand follows the Azure LLM trace that `experiments/allowance-bench` uses. The policy was developed on it with seeds 1 to 3, and then frozen. The BurstGPT trace with seeds 11 to 13 was not looked at before. After the freeze one line changed, the fix in `two-gossips.patch`. The adaptive rows of the envelope were run again with it: all 116 were the same to the last digit.

## Load from 0.1 to 5,000 req/s, enough budget

![Wait and cost by load](charts/1-envelope.png)

The chart takes the better of the two tuned settings for each number by itself, so its orange line is a little better than any one setting. Median of 3 seeds; 1 seed at 2,000 and 5,000. "Spread": five regions, a fifth each, after the start-up phase. "Moving": 80% of demand in one region, which changes three times; the switches are included. "–": central turned callers away, so its bill is not comparable.

| demand | req/s | central p50 / p99 | tuned | adaptive | central $ | tuned $ | adaptive $ | $ over central | served: central, tuned, adaptive | adaptive + early start $ |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| moving | 0.1 | 92 / 238 | 90 / 256 | 89 / 251 | 2.31 | 10.59 | 2.32 | 1% | 100, 100, 100% | 2.32 |
| moving | 0.3 | 120 / 302 | 6.0 / 383 | 134 / 372 | 2.31 | 14.31 | 2.72 | 18% | 100, 100, 100% | 2.31 |
| moving | 1 | 92 / 235 | 5.6 / 234 | 5.9 / 354 | 2.31 | 9.72 | 2.50 | 8% | 100, 100, 100% | 2.31 |
| moving | 3 | 92 / 232 | 5.5 / 227 | 5.9 / 333 | 2.31 | 7.23 | 2.50 | 8% | 100, 100, 100% | 2.31 |
| moving | 10 | 92 / 232 | 5.5 / 147 | 6.0 / 334 | 2.31 | 5.30 | 2.77 | 20% | 100, 100, 100% | 2.31 |
| moving | 30 | 120 / 304 | 5.5 / 7.6 | 5.6 / 242 | 2.30 | 3.51 | 2.64 | 15% | 100, 100, 100% | 2.30 |
| moving | 100 | 107 / 299 | 5.6 / 8.2 | 5.6 / 8.0 | 2.20 | 2.48 | 2.46 | 11% | 100, 100, 100% | 2.19 |
| moving | 300 | 119 / 302 | 5.9 / 36 | 5.8 / 121 | 1.69 | 2.16 | 2.23 | 32% | 100, 100, 100% | 2.30 |
| moving | 1000 | 1115 / 1301 | 6.8 / 635 | 6.4 / 330 | 0.90 | 2.02 | 2.08 | – | 57, 100, 100% | 2.15 |
| spread | 0.1 | 179 / 371 | 187 / 376 | 195 / 375 | 2.31 | 8.01 | 2.32 | 1% | 100, 100, 100% | 2.32 |
| spread | 0.3 | 181 / 300 | 167 / 414 | 133 / 306 | 2.31 | 10.28 | 2.31 | 0% | 100, 100, 100% | 2.31 |
| spread | 1 | 136 / 256 | 8.2 / 250 | 132 / 250 | 2.31 | 12.82 | 2.31 | 0% | 100, 100, 100% | 2.31 |
| spread | 3 | 138 / 254 | 5.5 / 235 | 130 / 248 | 2.31 | 8.84 | 2.31 | 0% | 100, 100, 100% | 2.31 |
| spread | 10 | 135 / 255 | 5.5 / 7.2 | 115 / 249 | 2.31 | 4.54 | 2.45 | 6% | 100, 100, 100% | 2.31 |
| spread | 30 | 184 / 372 | 5.5 / 7.1 | 5.5 / 93 | 2.30 | 3.19 | 2.81 | 22% | 100, 100, 100% | 2.30 |
| spread | 100 | 137 / 251 | 5.5 / 7.5 | 5.5 / 7.4 | 2.24 | 3.08 | 2.57 | 15% | 100, 100, 100% | 2.22 |
| spread | 300 | 182 / 373 | 5.6 / 7.9 | 5.6 / 7.9 | 1.76 | 2.42 | 2.37 | 35% | 100, 100, 100% | 2.24 |
| spread | 1000 | 1184 / 1302 | 6.2 / 9.2 | 6.0 / 8.9 | 0.98 | 2.06 | 2.15 | – | 63, 100, 100% | 2.14 |
| moving | 2000 | 1099 / 1241 | 7.9 / 987 | 6.7 / 569 | 0.63 | 2.00 | 2.02 | – | 32, 100, 100% | 2.03 |
| moving | 5000 | 1125 / 1237 | 34 / 1009 | 8.5 / 1007 | 0.40 | 1.93 | 1.81 | – | 15, 98, 99% | 1.82 |
| spread | 2000 | 1186 / 1375 | 6.5 / 124 | 6.3 / 305 | 0.62 | 1.92 | 1.96 | – | 32, 100, 100% | 1.95 |
| spread | 5000 | 1135 / 1254 | 6.8 / 562 | 7.0 / 762 | 0.41 | 1.92 | 1.72 | – | 17, 98, 97% | 1.79 |

The same on the trace that the policy had not seen (BurstGPT, seeds 11 to 13):

| demand | req/s | central p50 / p99 | tuned | adaptive | central $ | tuned $ | adaptive $ | $ over central | served: central, tuned, adaptive | adaptive + early start $ |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| moving | 0.3 | 97 / 247 | 5.6 / 247 | 5.6 / 354 | 2.31 | 7.90 | 2.43 | 5% | 100, 100, 100% | 2.31 |
| moving | 3 | 146 / 300 | 5.5 / 111 | 5.6 / 270 | 2.31 | 3.67 | 2.62 | 13% | 100, 100, 100% | 2.31 |
| moving | 10 | 146 / 300 | 5.6 / 89 | 5.6 / 171 | 2.28 | 2.81 | 2.54 | 11% | 100, 100, 100% | 2.27 |
| moving | 30 | 122 / 304 | 5.7 / 139 | 5.7 / 89 | 2.10 | 2.59 | 2.38 | 13% | 100, 100, 100% | 2.09 |
| moving | 100 | 112 / 295 | 5.5 / 7.7 | 5.6 / 97 | 2.04 | 2.68 | 2.37 | 16% | 100, 100, 100% | 2.20 |
| moving | 300 | 157 / 1191 | 5.9 / 987 | 5.8 / 397 | 1.14 | 2.03 | 2.15 | – | 61, 100, 100% | 2.08 |
| moving | 1000 | 407 / 1214 | 8.6 / 1011 | 8.1 / 1054 | 0.93 | 1.98 | 1.83 | – | 56, 91, 96% | 1.75 |
| spread | 0.3 | 207 / 286 | 5.6 / 297 | 130 / 271 | 2.31 | 11.31 | 2.36 | 2% | 100, 100, 100% | 2.31 |
| spread | 3 | 172 / 289 | 5.5 / 152 | 5.6 / 224 | 2.31 | 4.39 | 2.95 | 28% | 100, 100, 100% | 2.31 |
| spread | 10 | 170 / 283 | 5.5 / 7.3 | 5.5 / 89 | 2.30 | 3.01 | 2.68 | 16% | 100, 100, 100% | 2.29 |
| spread | 30 | 175 / 254 | 5.5 / 7.5 | 5.6 / 88 | 2.15 | 2.48 | 2.49 | 16% | 100, 100, 100% | 2.13 |
| spread | 100 | 197 / 258 | 5.8 / 8.4 | 5.8 / 8.4 | 1.76 | 2.28 | 2.22 | 26% | 100, 100, 100% | 2.12 |
| spread | 300 | 91 / 272 | 5.8 / 9.4 | 5.7 / 9.2 | 1.33 | 2.29 | 2.14 | – | 82, 100, 100% | 2.14 |
| spread | 1000 | 1007 / 1305 | 5.9 / 55 | 5.8 / 768 | 0.56 | 1.95 | 1.73 | – | 27, 100, 97% | 1.76 |

## Budget for 90% of the demand

The end of the budget is the worst case for shares: units are in the wrong place. The adaptive policy then hands the shares back and lets the leader sell the rest. This helps against tuned, and does not reach central.

| demand | req/s | central p50 / p99 | tuned | adaptive | central $ | tuned $ | adaptive $ | served: central, tuned, adaptive | adaptive + early start $ |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| moving | 1 | 124 / 237 | 5.6 / 259 | 104 / 350 | 2.11 | 15.04 | 2.43 | 91, 91, 91% | 2.12 |
| moving | 3 | 123 / 233 | 5.6 / 262 | 105 / 358 | 2.11 | 10.73 | 2.43 | 91, 91, 91% | 2.14 |
| moving | 10 | 102 / 233 | 5.5 / 406 | 92 / 775 | 2.09 | 6.51 | 2.51 | 90, 89, 89% | 2.15 |
| moving | 30 | 131 / 306 | 5.6 / 1058 | 5.7 / 300 | 2.08 | 3.99 | 2.46 | 90, 90, 90% | 2.11 |
| moving | 100 | 107 / 303 | 5.6 / 1380 | 5.7 / 511 | 2.00 | 2.63 | 2.29 | 90, 90, 90% | 2.00 |
| moving | 300 | 108 / 304 | 6.1 / 1695 | 6.8 / 760 | 1.49 | 2.37 | 2.04 | 85, 86, 85% | 2.19 |
| moving | 1000 | 1104 / 1299 | 7.0 / 2962 | 7.7 / 3036 | 0.90 | 1.87 | 1.78 | 57, 84, 84% | 1.90 |
| spread | 1 | 136 / 254 | 5.7 / 341 | 137 / 258 | 2.10 | 19.22 | 2.10 | 90, 90, 90% | 2.12 |
| spread | 3 | 136 / 255 | 5.6 / 514 | 134 / 259 | 2.10 | 9.10 | 2.09 | 90, 91, 90% | 2.11 |
| spread | 10 | 135 / 253 | 5.6 / 881 | 135 / 259 | 2.03 | 6.73 | 2.04 | 87, 88, 87% | 2.07 |
| spread | 30 | 176 / 366 | 5.6 / 1502 | 129 / 935 | 2.02 | 3.95 | 2.78 | 87, 87, 87% | 2.08 |
| spread | 100 | 182 / 302 | 5.6 / 1607 | 5.8 / 733 | 1.97 | 2.81 | 2.41 | 87, 87, 87% | 2.00 |
| spread | 300 | 132 / 254 | 5.7 / 1637 | 5.9 / 645 | 1.53 | 2.46 | 2.02 | 85, 85, 84% | 2.14 |
| spread | 1000 | 1117 / 1249 | 6.6 / 2272 | 6.6 / 2335 | 0.84 | 1.90 | 1.87 | 52, 85, 86% | 1.94 |

Early start books work that was aborted after the budget was gone as overrun: 12 of 42 adaptive runs had some (and 2 of 42 central ones), at most 400 units ($0.04), and once 2,244 units at 1,000 req/s. That is money the caller had already spent, not units sold twice.

## Hazards

**Demand that flaps** (`results/hazards-flapping.json`, 3 seeds, 180 s). Demand jumps between 2 and 60 req/s, or all of it goes from region to region, every 3, 10, 30 or 60 s.

![Cost under flapping demand](charts/2-flapping.png)

| | central | shipped | tuned | adaptive |
|---|--:|--:|--:|--:|
| $ | 2.29–2.30 | 3.79–5.60 | 3.20–4.72 | 2.56–2.85 |
| p99, ms | 118–373 | 76–700 | 8–356 | 88–315 |
| copies started | 0 | 3–17 | 3–19 | 2–6 |
| leader moves | 0 | 2–35 | 0 | 0 |

**A crowd at a quiet object** (`results/hazards-burst.json`): 1 req/s for 30 s, then a crowd for 10 s. Full seconds until p99 stays under 100 ms. 3 seeds, 1 above 1,000 req/s.

| crowd, req/s | central | tuned | adaptive | turned away: central | turned away: adaptive |
|--:|--:|--:|--:|--:|--:|
| 100 | never | 1 | 8 | 0 | 0 |
| 500 | never | 1 | 4 | 0 | 0 |
| 1,500 | never | 4 | 5 | 50% | 0 |
| 3,000 | never | 1 | 6 | 77% | 0 |

Tuned has a head start here: at 1 req/s it already pays for copies.

**The guarantee** (`results/hazards-guarantee.json`). 2% of messages lost, 3% delivered twice up to 2 s late, a node crashed every 0.6 s, and a policy sped up so that it switches all the time. The budget ends during the run.

| run | seeds | calls | crashes | copies started | leader moves | copies that gave up their share | units oversold | audits that do not add up |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| adaptive | 100 | 300,000 | 2,506 | 1,169 | 412 | 3,169 | 0 | 0 |
| adaptive, no copy ever hears an answer to its gossip | 50 | 150,000 | 1,284 | 553 | 162 | 353 | 0 | 0 |
| today's policy | 50 | 150,000 | 1,291 | 258 | 295 | – | 0 | 0 |

The second row began as a mistake in the test, which lost every gossip reply. It found a defect: in 9 of 100 seeds the audit did not add up (nothing was oversold). See the next section.

## The defect: `two-gossips.patch`

A copy that is told to stop sends one last gossip with its writes. Another gossip could start beside it. Both use the same field for "writes under way". If the first message was then lost, its writes were forgotten, while the units they had put back were still counted. So a write that a caller had been told is safe could disappear.

- The untouched runtime has it. The test in the patch fails there and passes with the fix.
- In today's runtime I found only one way in: the `flush` message to a copy that is stopping. No code in `runtime/src` sends it. The adaptive policy opened a second way.
- The stress harness did not find it in 200 seeds with the adaptive policy. That is a gap in the harness. `mutants/known.mjs` in the patch says so.

With only this patch, `SEEDS=100 npm run stress` passes, and so do the simulator tests.

## One copy today, against central

Simulated, 3 seeds, the elastic object kept alone (`results/today-single.json`). Demand from five regions.

| req/s | central $ | alone $ | messages per request (central 2) | p50 central / alone |
|--:|--:|--:|--:|--:|
| 0.02 | 2.31 | 5.51 | 2.9 | 99 / 98 |
| 0.1 | 2.31 | 5.26 | 2.6 | 97 / 99 |
| 1 | 2.31 | 3.80 | 2.2 | 86 / 89 |
| 10 | 2.31 | 2.49 | 2.0 | 87 / 89 |
| 100 | 2.24 | 2.25 | 2.0 | 90 / 91 |
| 400 | 1.65 | 1.65 | 2.0 | 103 / 103 |

Rows are the same, 2 per request. The difference is time awake: the leader keeps a timer for a second after each call. To create the object takes 4 rows and 4 messages, against 1 and 1.

**Steady demand, 10 minutes** (`results/today-flapping.json`). Shipped at 10 req/s: 11 copies started and 101 leader moves, $7.43. Tuned at 0.5 req/s: 138 copies started, $29.04.

## Local Durable Objects

*Measured*: real time, local workerd on one laptop, no injected latency, no copies, single calls (not requests), 3 rounds in turn. Other work was running (load 8 to 18), so read it as a rough check.

| calls/s | plain object p50 / p99 | elastic, today's policy | elastic, adaptive | rows per call, elastic |
|--:|--:|--:|--:|--:|
| 50 | 6.2 / 40 ms | 7.4 / 14 ms | 8.4 / 23 ms | 1.0 |
| 150 | 5.2 / 272 ms | 7.3 / 98 ms | 9.3 / 266 ms | 0.6–1.0 |

So the elastic object took 1 to 4 ms longer at the median. An earlier run under more load gave 7 ms for the plain object against 34 and 38 ms at 150 calls/s. That run was not kept as a file. Neither says anything about the tail.

## Checks on the patched copy

| check | result |
|---|---|
| typecheck | clean |
| `npm run test:sim` | 216 of 216 pass |
| `SEEDS=100 KEEP_GOING=1 npm run stress`, today's policy | pass |
| the same with `POLICY=adaptive` | pass |
| `npm run test:workers` | 10 of 10 pass |
| `examples/` typecheck and tests | clean, 9 of 9 pass |
| `npm run mutants -- --check` | all 164 apply |
| the 6 new mutants, with `POLICY=adaptive` | the harness kills 2; the other 4 only by a direct test each |
| `policy: "fixed"` against today's runtime | 18 runs the same to the last digit (`tests/same.mjs`) |

Not run: `npm run mutants -- --all`, the `classify` check, the demo, the other adapters, anything on a real network.

## How to run

Node 24. `runtime/node_modules` must be there (`cd runtime && npm ci`). At most two processes run at a time.

```sh
npm ci
npm run setup                     # copies runtime/ of commit 0242e09 to the temporary directory and applies adaptive.patch
npm test                          # alongside.ts, and that policy "fixed" is today's runtime (30 s)
npm run today                     # what the runtime does today
RATES=1,30 npm run bench -- envelope dev         # two loads, a minute
RATES=0.1,0.3,1,3,10,30,100,300,1000 npm run bench -- envelope       # the table (15 minutes)
SEEDS=1 RATES=2000,5000 npm run bench -- envelope envelope-high
TRACE=burstgpt FROM=11 RATES=0.3,3,10,30,100,300,1000 npm run bench -- envelope envelope-burstgpt
npm run bench -- tight
npm run margins -- tight          # any result as a table
npm run hazards -- burst          # or flapping, or guarantee (FROM, SEEDS, POLICY=fixed, DEAF=1)
npm run measure                   # local workerd on port 8797; it stops it again
../simulation/.venv/bin/python plots.py
```

`RUNTIME_DIR` names another patched copy. `node setup.mjs --save` writes the patch from it. `npm run typecheck` checks against today's runtime, so it leaves out `src/hazards.ts`, which imports the policy.

| File | |
|---|---|
| `adaptive.patch` | the policy, its tests and mutants. New file: `runtime/src/core/adaptive.ts` |
| `two-gossips.patch` | the fix for today's runtime, with its test. `adaptive.patch` has the fix too: apply one or the other |
| `src/today.ts`, `src/inspect.ts` | what the runtime does now |
| `src/systems.ts`, `src/drive.ts`, `src/bench.ts`, `src/bill.ts` | the systems, one run, the loads, who sends and writes what |
| `src/hazards.ts` | burst, flapping, guarantee |
| `src/alongside.ts` | early start with the public API |
