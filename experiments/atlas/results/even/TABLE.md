# Results

Written by `npm run table`. Simulated latencies in ms (p50 / p99) after the first 5 s, modelled dollars per million calls. Medians of the seeds. The rule of the verdict is at the top of `src/table.ts`.

| workload | load | verdict | against central | against the standard design |
|---|---|---|---|---|
| auction | 300/s | **lose** | tie. Better: view p50 3.5 against 101 ms, view p99 4.5 against 217 ms. Worse: bid p99 455 against 217 ms | lose. Worse: bid p99 455 against 217 ms |
| auction | 3000/s | **tie** | win. Better: the other fails: 33.4% answered | tie |
| game economy | 300/s | **tie** | tie. Better: item p50 3.5 against 101 ms, item p99 5.2 against 217 ms, mint p50 5.5 against 103 ms. Worse: trade p99 377 against 219 ms | tie. Better: item p50 3.5 against 108 ms, item p99 5.2 against 300 ms. Worse: mint p99 307 against 7.5 ms |
| game economy | 3000/s | **tie** | win. Better: the other fails: 33.6% answered | tie. Better: item p50 3.7 against 107 ms, item p99 7.2 against 301 ms. Worse: mint p99 530 against 8.4 ms |
| promo code | 300/s | **tie** | win. Better: left p50 3.5 against 101 ms, left p99 4.2 against 217 ms | tie |
| promo code | 3000/s | **lose** | tie. Worse: 63.3% answered | lose. Worse: 63.3% answered |

## Numbers

### auction

Standard design: one writer, reads from a regional cache of 0.5 s.

| load | system | rule and answers | answered | first 5 s | latency by method | bid p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok (42% of bids in time were high enough) | 100.0% | 100.0% | bid 106 / 455; view 3.5 / 4.5 | 107 / 104 / 118 | – | 0.0% | 0.36 |
| 300 | central, 1,000/s | ok (48% of bids in time were high enough) | 100.0% | 100.0% | bid 102 / 217; view 101 / 217 | 101 / 100 / 103 | – | 0.0% | 0.19 |
| 300 | central, 20,000/s | ok (48% of bids in time were high enough) | 100.0% | 100.0% | bid 101 / 215; view 100 / 216 | 101 / 99 / 101 | – | 0.0% | 0.19 |
| 300 | standard design | ok (42% of bids in time were high enough) | 100.0% | 100.0% | bid 102 / 217; view 3.5 / 4.5 | 103 / 101 / 103 | – | 0.0% | 0.19 |
| 3000 | elastic, tuned | ok (25% of bids in time were high enough) | 100.0% | 100.0% | bid 104 / 220; view 3.7 / 6.5 | 104 / 104 / 104 | – | 0.0% | 0.24 |
| 3000 | central, 1,000/s | **33.4% answered** (7% of bids in time were high enough) | 33.4% | 39.9% | bid 1101 / 1216; view 1101 / 1217 | 1100 / 1101 / 1101 | – | 0.0% | 0.15 |
| 3000 | central, 20,000/s | ok (28% of bids in time were high enough) | 100.0% | 100.0% | bid 100 / 215; view 100 / 216 | 100 / 100 / 100 | – | 0.0% | 0.17 |
| 3000 | standard design | ok (26% of bids in time were high enough) | 100.0% | 100.0% | bid 101 / 217; view 3.6 / 5.1 | 101 / 101 / 101 | – | 0.0% | 0.17 |

### game economy

Standard design: stock split over regional objects that keep their own items; when empty, ask the next one.

| load | system | rule and answers | answered | first 5 s | latency by method | mint p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok (2.9% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 5.2; mint 5.5 / 307; trade 106 / 377 | 5.5 / 5.5 / 5.5 | 100.0% | – | 0.91 |
| 300 | elastic, as shipped | ok (3.2% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 5.3; mint 5.5 / 195; trade 109 / 486 | 5.5 / 5.5 / 5.5 | 100.0% | – | 0.93 |
| 300 | central, 1,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 101 / 217; mint 103 / 219; trade 103 / 219 | 103 / 104 / 102 | 100.0% | – | 0.62 |
| 300 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 100 / 216; mint 102 / 218; trade 102 / 218 | 102 / 102 / 101 | 100.0% | – | 0.61 |
| 300 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 108 / 300; mint 5.4 / 7.5; trade 109 / 303 | 5.5 / 5.6 / 3.7 | 100.0% | – | 0.63 |
| 3000 | elastic, tuned | ok (5.3% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.7 / 7.2; mint 5.8 / 530; trade 106 / 365 | 5.8 / 5.8 / 5.6 | 100.0% | – | 0.58 |
| 3000 | elastic, as shipped | ok (4.8% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.7 / 7.1; mint 5.7 / 204; trade 105 / 314 | 5.8 / 5.8 / 5.4 | 100.0% | – | 0.56 |
| 3000 | central, 1,000/s | **33.6% answered** (0.0% of trades refused as "unknown item") | 33.6% | 40.5% | item 1100 / 1216; mint 1103 / 1218; trade 1103 / 1219 | 1103 / 1103 / 1104 | 49.5% | – | 0.30 |
| 3000 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 100 / 216; mint 102 / 218; trade 103 / 219 | 103 / 103 / 101 | 100.0% | – | 0.31 |
| 3000 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 107 / 301; mint 5.4 / 8.4; trade 109 / 303 | 5.6 / 5.6 / 3.6 | 100.0% | – | 0.62 |

### promo code

Standard design: one writer with a read cache of 0.5 s per region; at 3,000/s, objects by hash of the user, each with a part of the stock.

| load | system | rule and answers | answered | first 5 s | latency by method | claim p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok | 100.0% | 100.0% | claim 103 / 221; left 3.5 / 4.2 | 103 / 103 / 104 | 100.0% | – | 0.85 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | claim 102 / 219; left 101 / 217 | 103 / 103 / 102 | 100.0% | – | 0.56 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | claim 101 / 217; left 100 / 216 | 102 / 102 / 100 | 100.0% | – | 0.55 |
| 300 | standard design | ok | 100.0% | 100.0% | claim 102 / 218; left 3.5 / 4.2 | 103 / 103 / 101 | 100.0% | – | 0.56 |
| 3000 | elastic, tuned | **63.3% answered** | 63.3% | 68.0% | claim 1103 / 1219; left 86 / 255 | 1103 / 1103 / 1104 | 77.1% | – | 0.33 |
| 3000 | central, 1,000/s | **33.3% answered** | 33.3% | 40.3% | claim 1103 / 1219; left 1101 / 1216 | 1103 / 1103 / 1103 | 55.4% | – | 0.31 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | claim 102 / 217; left 100 / 216 | 103 / 103 / 100 | 100.0% | – | 0.26 |
| 3000 | standard design | ok | 100.0% | 100.0% | claim 103 / 219; left 102 / 218 | 104 / 104 / 102 | 100.0% | – | 0.52 |
