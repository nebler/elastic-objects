# Lab run: smoke

**LOCAL REHEARSAL on workerd on one busy laptop. No number here is a measurement of Cloudflare.**

2026-12-25T04:50:46.695Z, 3.1 minutes. Commit `aca7409` with uncommitted changes. Every check passed.

## Where things landed

| region | generator is in | as asked | object is in | as asked |
| --- | --- | --- | --- | --- |
| us-east | local (?) | cannot tell | local (?) | cannot tell |
| us-west | local (?) | cannot tell | local (?) | cannot tell |
| eu | local (?) | cannot tell | local (?) | cannot tell |
| asia | local (?) | cannot tell | local (?) | cannot tell |
| sa | local (?) | cannot tell | local (?) | cannot tell |

## Connection limit

24 calls of 250 ms each, sent together from one request, took 315 ms: calls to Durable Objects do not queue behind the limit of six connections. The generators then used 30 lanes.

## Round trip, Worker to object

p50 in ms, and in brackets what `runtime/src/core/regions.ts` assumes. Rows call, columns answer.

| from \ to | us-east | us-west | eu | asia | sa |
| --- | --- | --- | --- | --- | --- |
| us-east | 1.0 (2) | 1.0 (65) | 2.0 (80) | 1.0 (150) | 1.0 (120) |
| us-west | 1.0 (65) | 1.0 (2) | 1.0 (140) | 1.0 (105) | 2.0 (175) |
| eu | 1.0 (80) | 1.0 (140) | 1.0 (2) | 2.0 (210) | 2.0 (190) |
| asia | 1.0 (150) | 2.0 (105) | 1.0 (210) | 1.0 (2) | 1.0 (260) |
| sa | 1.0 (120) | 1.0 (175) | 1.0 (190) | 1.0 (260) | 2.0 (2) |

## Round trip, object to object

p50 in ms, and in brackets what `runtime/src/core/regions.ts` assumes. Rows call, columns answer.

| from \ to | us-east | us-west | eu | asia | sa |
| --- | --- | --- | --- | --- | --- |
| us-east | 1.0 (2) | 1.0 (65) | 2.0 (80) | 2.0 (150) | 2.0 (120) |
| us-west | 1.0 (65) | 1.0 (2) | 1.0 (140) | 1.0 (105) | 1.0 (175) |
| eu | 2.0 (80) | 2.0 (140) | 2.0 (2) | 1.0 (210) | 2.0 (190) |
| asia | 1.0 (150) | 1.0 (105) | 1.0 (210) | 1.0 (2) | 1.0 (260) |
| sa | 1.0 (120) | 1.0 (175) | 1.0 (190) | 2.0 (260) | 2.0 (2) |

## Storage commit

`put` then `sync()`, one at a time. The durability numbers assume 2 ms.

| region | 300 bytes: mean / p50 / p99 ms | 20 kB: mean / p50 / p99 ms |
| --- | --- | --- |
| us-east | <1 / <1 / 5.0 | <1 / <1 / 2.0 |
| us-west | <1 / <1 / 3.0 | <1 / <1 / 7.0 |
| eu | <1 / <1 / 16 | 1.3 / 1.0 / 14 |
| asia | <1 / <1 / 8.0 | <1 / <1 / 1.0 |
| sa | <1 / <1 / 15 | 1.3 / 1.0 / 15 |

## Ticket sale, steady load

184 calls/s succeeded. Errors: none. In the 10 s before that, while the first copies started: 2000 of 2000 calls, errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| us-east | `stock` | 542 | 5.9 / 190 | 324 / 1402 |
| us-east | `buy` | 346 | 12 / 230 | 219 / 1335 |
| us-east | `join` | 244 | 12 / 199 | 267 / 1545 |
| us-east | `addTickets` | 18 | 15 / 40 | 267 / 1098 |
| asia | `buy` | 345 | 12 / 156 | 358 / 1402 |
| asia | `stock` | 559 | 5.9 / 190 | 254 / 1472 |
| asia | `join` | 238 | 12 / 209 | 267 / 1271 |
| asia | `addTickets` | 8 | 6.9 / 56 | 503 / 1153 |
| eu | `stock` | 593 | 5.9 / 122 | 324 / 1472 |
| eu | `join` | 194 | 12 / 341 | 242 / 1472 |
| eu | `buy` | 348 | 13 / 254 | 280 / 1271 |
| eu | `addTickets` | 9 | 9.2 / 33 | 141 / 860 |
| us-west | `stock` | 577 | 5.9 / 135 | 294 / 1402 |
| us-west | `join` | 221 | 13 / 128 | 324 / 1335 |
| us-west | `buy` | 337 | 12 / 135 | 254 / 1472 |
| us-west | `addTickets` | 7 | 26 / 79 | 743 / 1153 |
| sa | `stock` | 575 | 5.9 / 111 | 254 / 1402 |
| sa | `buy` | 334 | 12 / 242 | 280 / 1472 |
| sa | `join` | 220 | 12 / 242 | 375 / 1402 |
| sa | `addTickets` | 14 | 11 / 280 | 135 / 819 |

| node | asked for | is in | which is |
| --- | --- | --- | --- |
| leader | sa | local | ? |
| copy | us-east | local | ? |
| copy | us-west | local | ? |
| copy | eu | local | ? |
| copy | asia | local | ? |
| copy | sa | local | ? |

## Leader moves

Longest silence in a stream of 20 exclusive calls a second from us-east. It contains the usual 50 ms between two calls. “Not moved” means that the leader was already there: the policy also moves it.

| to | moved | longest silence ms | exclusive p50 / p99 ms | errors in the stream |
| --- | --- | --- | --- | --- |
| eu | yes | 319 | 14 / 358 | none |
| asia | yes | 435 | 23 / 242 | none |
| us-east | no | 493 | 15 / 141 | none |

Other load meanwhile: 9782 of 9782 calls succeeded. Errors: none.

## Sell-out

500 sold of 500. Errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| eu | `buy` | 438 | 6.9 / 503 | 101 / 1211 |
| us-east | `buy` | 437 | 6.9 / 101 | 101 / 1211 |
| us-west | `buy` | 437 | 6.9 / 122 | 101 / 1211 |
| asia | `buy` | 437 | 8.0 / 106 | 106 / 1211 |
| sa | `buy` | 437 | 6.9 / 101 | 101 / 1211 |

## Spend budget

Errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| eu | `spend` | 364 | 10 / 101 | 21 / 479 |
| eu | `left` | 33 | 5.9 / 36 | 16 / 435 |
| eu | `refill` | 3 | 16 / 18 | 75 / 503 |
| us-east | `spend` | 363 | 10 / 101 | 21 / 479 |
| us-east | `left` | 34 | 5.9 / 56 | 16 / 503 |
| us-east | `refill` | 3 | 14 / 28 | 71 / 135 |
| us-west | `spend` | 354 | 10 / 101 | 21 / 528 |
| us-west | `left` | 39 | 6.9 / 28 | 14 / 324 |
| us-west | `refill` | 7 | 14 / 51 | 30 / 87 |
| asia | `spend` | 372 | 9.2 / 101 | 21 / 503 |
| asia | `left` | 26 | 6.9 / 48 | 23 / 267 |
| asia | `refill` | 2 | 8.0 / 9.2 | 13 / 15 |
| sa | `spend` | 349 | 9.2 / 87 | 24 / 503 |
| sa | `left` | 44 | 6.9 / 42 | 20 / 414 |
| sa | `refill` | 7 | 13 / 341 | 62 / 414 |

## Idle objects

Left alone for 45 s, then called from eu.

| object | create ms | first call ms | call after idle ms | next call ms | had left memory |
| --- | --- | --- | --- | --- | --- |
| 1 | 28 | 6.0 | 10 | 2.0 | yes |
| 2 | 121 | 3.0 | 14 | 1.0 | yes |
| 3 | 77 | 2.0 | 34 | 5.0 | yes |

## Kill switch

The kill took 164 ms and destroyed 6 objects.

## Checks

| check | result | detail |
| --- | --- | --- |
| warm-up: at most 30% of calls failed | ok | 0 of 2000 {} |
| steady load: at most 5% of calls failed | ok | 0 of 5729 {} |
| load during moves: at most 30% of calls failed | ok | 0 of 9782 {} |
| leader moves: at least one took place | ok |  |
| sale: the audit is consistent | ok |  |
| sale: pool + shares + taken == issued | ok | 15642 + 19 + 5122 = 20783 |
| sale: no ticket was sold twice | ok | 5122 sold, 5122 different |
| sale: nothing was oversold | ok | 5122 of 20783 |
| sale: every acknowledged purchase is there | ok | 0 of 5122 missing |
| sale: purchases | ok | 5122 in the object, 5122 acknowledged, 0 unknown |
| sale: joins | ok | 3475 in the object, 3475 acknowledged, 0 unknown |
| sell-out: at most 5% of calls failed | ok | 0 of 2186 {} |
| sell-out: the audit is consistent | ok |  |
| sell-out: pool + shares + taken == issued | ok | 0 + 0 + 500 = 500 |
| sell-out: no ticket was sold twice | ok | 500 sold, 500 different |
| sell-out: nothing was oversold | ok | 500 of 500 |
| sell-out: every acknowledged purchase is there | ok | 0 of 500 missing |
| sell-out: purchases | ok | 500 in the object, 500 acknowledged, 0 unknown |
| sell-out: joins | ok | 0 in the object, 0 acknowledged, 0 unknown |
| sell-out: every ticket was sold | ok | 500 of 500 |
| budget: at most 5% of calls failed | ok | 0 of 2000 {} |
| budget: the audit is consistent | ok |  |
| budget: pool + shares + taken == issued | ok | 9406 + 634 + 22160 = 32200 |
| budget: cents spent | ok | 22160 in the object, 22160 acknowledged, 0 unknown |
| budget: books and state agree | ok | 22160 taken, 22160 recorded |
| idle objects left memory | ok | 3 of 3 |
| kill switch: the generator stopped | ok | after 5503 ms of 20 s |
| kill switch: every object is destroyed | ok | 6 destroyed  |
| kill switch: calls are refused | ok |  |
