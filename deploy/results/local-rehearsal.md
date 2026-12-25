# Lab run: local

**LOCAL REHEARSAL on workerd on one busy laptop. No number here is a measurement of Cloudflare.**

2026-12-25T04:47:11.720Z, 3.5 minutes. Commit `aca7409` with uncommitted changes. Every check passed.

## Where things landed

| region | generator is in | as asked | object is in | as asked |
| --- | --- | --- | --- | --- |
| us-east | local (?) | cannot tell | local (?) | cannot tell |
| us-west | local (?) | cannot tell | local (?) | cannot tell |
| eu | local (?) | cannot tell | local (?) | cannot tell |
| asia | local (?) | cannot tell | local (?) | cannot tell |
| sa | local (?) | cannot tell | local (?) | cannot tell |

## Connection limit

24 calls of 250 ms each, sent together from one request, took 302 ms: calls to Durable Objects do not queue behind the limit of six connections. The generators then used 30 lanes.

## Round trip, Worker to object

p50 in ms, and in brackets what `runtime/src/core/regions.ts` assumes. Rows call, columns answer.

| from \ to | us-east | us-west | eu | asia | sa |
| --- | --- | --- | --- | --- | --- |
| us-east | 2.0 (2) | 2.0 (65) | 2.0 (80) | 2.0 (150) | 2.0 (120) |
| us-west | 1.0 (65) | 1.0 (2) | 1.0 (140) | 1.0 (105) | 1.0 (175) |
| eu | 1.0 (80) | 1.0 (140) | 1.0 (2) | 1.0 (210) | 3.0 (190) |
| asia | 1.0 (150) | 1.0 (105) | 1.0 (210) | 1.0 (2) | 1.0 (260) |
| sa | 1.0 (120) | 1.0 (175) | 1.0 (190) | 1.0 (260) | 1.0 (2) |

## Round trip, object to object

p50 in ms, and in brackets what `runtime/src/core/regions.ts` assumes. Rows call, columns answer.

| from \ to | us-east | us-west | eu | asia | sa |
| --- | --- | --- | --- | --- | --- |
| us-east | 2.0 (2) | 3.0 (65) | 2.0 (80) | 2.0 (150) | 2.0 (120) |
| us-west | 1.0 (65) | 1.0 (2) | 1.0 (140) | 1.0 (105) | 1.0 (175) |
| eu | 1.0 (80) | 1.0 (140) | 1.0 (2) | 1.0 (210) | 1.0 (190) |
| asia | 1.0 (150) | 1.0 (105) | 1.0 (210) | 1.0 (2) | 1.0 (260) |
| sa | 1.0 (120) | 1.0 (175) | 1.0 (190) | 1.0 (260) | 2.0 (2) |

## Storage commit

`put` then `sync()`, one at a time. The durability numbers assume 2 ms.

| region | 300 bytes: mean / p50 / p99 ms | 20 kB: mean / p50 / p99 ms |
| --- | --- | --- |
| us-east | <1 / <1 / 1.0 | <1 / <1 / 1.0 |
| us-west | <1 / <1 / 7.0 | <1 / 1.0 / 1.0 |
| eu | <1 / <1 / 1.0 | <1 / <1 / 2.0 |
| asia | <1 / <1 / 1.0 | <1 / <1 / 2.0 |
| sa | <1 / <1 / 2.0 | <1 / <1 / 4.0 |

## Ticket sale, steady load

60 calls/s succeeded. Errors: none. In the 10 s before that, while the first copies started: 600 of 600 calls, errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| us-west | `buy` | 56 | 3.0 / 87 | 4.7 / 87 |
| us-west | `join` | 40 | 2.0 / 75 | 4.0 / 96 |
| us-west | `stock` | 140 | 2.0 / 20 | 3.3 / 91 |
| us-west | `addTickets` | 4 | 2.0 / 3.0 | 4.4 / 6.5 |
| eu | `buy` | 77 | 4.9 / 68 | 7.2 / 83 |
| eu | `stock` | 110 | 3.0 / 26 | 5.7 / 87 |
| eu | `join` | 51 | 4.9 / 75 | 6.9 / 91 |
| eu | `addTickets` | 2 | 4.0 / 20 | 5.9 / 36 |
| asia | `buy` | 76 | 4.9 / 68 | 7.2 / 111 |
| asia | `stock` | 123 | 3.0 / 62 | 5.9 / 79 |
| asia | `join` | 39 | 4.9 / 23 | 6.9 / 53 |
| asia | `addTickets` | 2 | 3.0 / 6.9 | 4.7 / 9.2 |
| sa | `stock` | 120 | 3.0 / 18 | 6.2 / 68 |
| sa | `buy` | 72 | 5.9 / 75 | 11 / 96 |
| sa | `join` | 44 | 4.0 / 91 | 7.6 / 116 |
| sa | `addTickets` | 4 | 6.9 / 10 | 10 / 26 |
| us-east | `stock` | 126 | 15 / 199 | 20 / 324 |
| us-east | `buy` | 75 | 14 / 254 | 18 / 267 |
| us-east | `join` | 37 | 15 / 341 | 20 / 341 |
| us-east | `addTickets` | 2 | 13 / 21 | 14 / 21 |

| node | asked for | is in | which is |
| --- | --- | --- | --- |
| leader | us-east | local | ? |
| copy | us-east | local | ? |
| copy | us-west | local | ? |
| copy | eu | local | ? |
| copy | asia | local | ? |
| copy | sa | local | ? |

## Leader moves

Longest silence in a stream of 20 exclusive calls a second from us-east. It contains the usual 50 ms between two calls. “Not moved” means that the leader was already there: the policy also moves it.

| to | moved | longest silence ms | exclusive p50 / p99 ms | errors in the stream |
| --- | --- | --- | --- | --- |
| eu | yes | 326 | 20 / 219 | none |
| asia | yes | 1024 | 30 / 860 | none |
| us-east | no | 803 | 26 / 819 | none |

Other load meanwhile: 2997 of 2997 calls succeeded. Errors: none.

## Deploy of new code during the sale

600 of 600 calls succeeded. Errors: none.

| after s | build of each node (* leader) |
| --- | --- |

## Injected crashes

Crashed: sa (leader), us-east, us-west, eu. 775 of 780 calls succeeded. Errors: buy:unreachable:unknown ×2, join:unreachable:unknown ×3.

## Sell-out

60 sold of 60. Errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| us-west | `buy` | 80 | 4.0 / 71 | 5.9 / 79 |
| eu | `buy` | 80 | 4.9 / 68 | 8.0 / 87 |
| asia | `buy` | 80 | 4.9 / 62 | 9.2 / 83 |
| sa | `buy` | 80 | 4.9 / 68 | 12 / 87 |
| us-east | `buy` | 80 | 21 / 190 | 24 / 209 |

## Spend budget

Errors: none.

| caller in | method | ok | service p50 / p99 ms | response p50 / p99 ms |
| --- | --- | --- | --- | --- |
| us-west | `spend` | 73 | 4.0 / 19 | 8.0 / 40 |
| us-west | `left` | 7 | 2.0 / 3.0 | 4.0 / 9.2 |
| asia | `spend` | 74 | 4.0 / 31 | 6.9 / 51 |
| asia | `left` | 5 | 5.9 / 8.0 | 8.0 / 11 |
| asia | `refill` | 1 | 6.9 / 6.9 | 9.2 / 9.2 |
| eu | `spend` | 71 | 4.9 / 33 | 6.9 / 51 |
| eu | `left` | 7 | 2.0 / 4.0 | 5.9 / 10 |
| eu | `refill` | 2 | 3.0 / 3.0 | 4.0 / 6.9 |
| sa | `spend` | 69 | 4.0 / 71 | 10 / 87 |
| sa | `left` | 10 | 1.0 / 6.9 | 5.9 / 24 |
| sa | `refill` | 1 | 2.0 / 2.0 | 4.0 / 4.0 |
| us-east | `spend` | 68 | 12 / 101 | 16 / 106 |
| us-east | `left` | 11 | 20 / 79 | 23 / 83 |
| us-east | `refill` | 1 | 6.9 / 6.9 | 8.0 / 8.0 |

## Idle objects

Left alone for 25 s, then called from eu.

| object | create ms | first call ms | call after idle ms | next call ms | had left memory |
| --- | --- | --- | --- | --- | --- |
| 1 | 56 | 2.0 | 15 | 3.0 | yes |
| 2 | 25 | 3.0 | 7.0 | 3.0 | yes |

## Ceiling of one object

Callers in us-east. A row with less than 100% sent is limited by the generator or by the queue in front of the object.

| what | offered/s | ok/s | sent | service p50 ms | response p50 / p99 ms | errors |
| --- | --- | --- | --- | --- | --- | --- |
| plain, no write | 50 | 50 | 100% | 2.0 | 4.9 / 27 | none |
| plain, no write | 100 | 100 | 100% | 2.0 | 4.0 / 20 | none |
| plain, one write | 50 | 50 | 100% | 2.0 | 4.9 / 23 | none |
| plain, one write | 100 | 100 | 100% | 2.0 | 4.0 / 24 | none |
| elastic read | 50 | 50 | 100% | 6.9 | 10 / 87 | none |
| elastic read | 100 | 100 | 100% | 4.9 | 6.9 / 75 | none |
| elastic merge | 50 | 50 | 100% | 6.9 | 10 / 46 | none |
| elastic merge | 100 | 100 | 100% | 4.9 | 6.9 / 34 | none |
| elastic exclusive | 50 | 50 | 100% | 4.9 | 8.0 / 26 | none |
| elastic exclusive | 100 | 100 | 100% | 4.9 | 8.0 / 44 | none |

## Kill switch

The kill took 152 ms and destroyed 7 objects.

## Checks

| check | result | detail |
| --- | --- | --- |
| warm-up: at most 30% of calls failed | ok | 0 of 600 {} |
| steady load: at most 5% of calls failed | ok | 0 of 1200 {} |
| load during moves: at most 30% of calls failed | ok | 0 of 2997 {} |
| leader moves: at least one took place | ok |  |
| load during the deploy: at most 30% of calls failed | ok | 0 of 600 {} |
| deploy: mixed versions were seen | ok | not possible locally: one process restarts whole |
| deploy: the new method works in the end | ok | 76 writes |
| load during crashes: at most 30% of calls failed | ok | 5 of 780 {"buy:unreachable:unknown":2,"join:unreachable:unknown":3} |
| sale: the audit is consistent | ok |  |
| sale: pool + shares + taken == issued | ok | 3884 + 20 + 1767 = 5671 |
| sale: no ticket was sold twice | ok | 1767 sold, 1767 different |
| sale: nothing was oversold | ok | 1767 of 5671 |
| sale: every acknowledged purchase is there | ok | 0 of 1767 missing |
| sale: purchases | ok | 1767 in the object, 1767 acknowledged, 2 unknown |
| sale: joins | ok | 1244 in the object, 1244 acknowledged, 3 unknown |
| sale: writes to the field that v2 added | ok | 76 in the object, 76 acknowledged, 0 unknown |
| sell-out: at most 5% of calls failed | ok | 0 of 400 {} |
| sell-out: the audit is consistent | ok |  |
| sell-out: pool + shares + taken == issued | ok | 0 + 0 + 60 = 60 |
| sell-out: no ticket was sold twice | ok | 60 sold, 60 different |
| sell-out: nothing was oversold | ok | 60 of 60 |
| sell-out: every acknowledged purchase is there | ok | 0 of 60 missing |
| sell-out: purchases | ok | 60 in the object, 60 acknowledged, 0 unknown |
| sell-out: joins | ok | 0 in the object, 0 acknowledged, 0 unknown |
| sell-out: every ticket was sold | ok | 60 of 60 |
| budget: at most 5% of calls failed | ok | 0 of 400 {} |
| budget: the audit is consistent | ok |  |
| budget: pool + shares + taken == issued | ok | 972 + 303 + 4225 = 5500 |
| budget: cents spent | ok | 4225 in the object, 4225 acknowledged, 0 unknown |
| budget: books and state agree | ok | 4225 taken, 4225 recorded |
| idle objects left memory | ok | 2 of 2 |
| ceiling: the elastic object is consistent after overload | ok |  |
| kill switch: the generator stopped | ok | after 4503 ms of 20 s |
| kill switch: every object is destroyed | ok | 7 destroyed  |
| kill switch: calls are refused | ok |  |
