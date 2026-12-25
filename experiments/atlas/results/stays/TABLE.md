# Results

Written by `npm run table`. Simulated latencies in ms (p50 / p99) after the first 5 s, modelled dollars per million calls. Medians of the seeds. The rule of the verdict is at the top of `src/table.ts`.

| workload | load | verdict | against central | against the standard design |
|---|---|---|---|---|
| auction | 300/s | **tie** | win. Better: view p99 4.8 against 209 ms | tie |
| auction | 3000/s | **tie** | win. Better: the other fails: 33.4% answered | tie |
| game economy | 300/s | **win** | win. Better: item p99 5.7 against 209 ms | win. Better: item p50 3.6 against 102 ms, item p99 5.7 against 293 ms, mint p99 171 against 283 ms, trade p50 5.7 against 105 ms |
| game economy | 3000/s | **win** | win. Better: the other fails: 33.6% answered | win. Better: item p50 3.7 against 106 ms, item p99 7.4 against 307 ms, mint p99 167 against 548 ms, trade p50 7.6 against 108 ms |
| promo code | 300/s | **tie** | win. Better: left p99 4.3 against 211 ms | tie |
| promo code | 3000/s | **lose** | tie. Worse: 63.3% answered | lose. Worse: 63.3% answered |

## Numbers

### auction

Standard design: one writer, reads from a regional cache of 0.5 s.

| load | system | rule and answers | answered | first 5 s | latency by method | bid p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok (68% of bids in time were high enough) | 100.0% | 100.0% | bid 5.7 / 211; view 3.5 / 4.8 | 5.7 / 5.7 / 5.7 | – | 0.0% | 0.28 |
| 300 | central, 1,000/s | ok (70% of bids in time were high enough) | 100.0% | 100.0% | bid 5.7 / 208; view 3.8 / 209 | 5.7 / 5.8 / 5.7 | – | 0.0% | 0.21 |
| 300 | central, 20,000/s | ok (70% of bids in time were high enough) | 100.0% | 100.0% | bid 4.7 / 207; view 2.7 / 208 | 4.7 / 4.6 / 4.7 | – | 0.0% | 0.21 |
| 300 | standard design | ok (67% of bids in time were high enough) | 100.0% | 100.0% | bid 5.6 / 207; view 3.5 / 4.8 | 5.6 / 5.6 / 5.6 | – | 0.0% | 0.21 |
| 3000 | elastic, tuned | ok (43% of bids in time were high enough) | 100.0% | 100.0% | bid 6.6 / 212; view 3.7 / 6.7 | 6.7 / 6.6 / 6.6 | – | 0.0% | 0.24 |
| 3000 | central, 1,000/s | **33.4% answered** (7% of bids in time were high enough) | 33.4% | 39.8% | bid 1003 / 1208; view 1003 / 1209 | 1003 / 1003 / 1003 | – | 0.0% | 0.15 |
| 3000 | central, 20,000/s | ok (54% of bids in time were high enough) | 100.0% | 100.0% | bid 4.7 / 207; view 2.7 / 208 | 4.7 / 4.7 / 4.6 | – | 0.0% | 0.20 |
| 3000 | standard design | ok (46% of bids in time were high enough) | 100.0% | 100.0% | bid 5.6 / 210; view 3.6 / 6.4 | 5.7 / 5.6 / 5.6 | – | 0.0% | 0.19 |

### game economy

Standard design: stock split over regional objects that keep their own items; when empty, ask the next one.

| load | system | rule and answers | answered | first 5 s | latency by method | mint p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok (2.7% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 5.6; mint 5.5 / 178; trade 90 / 450 | 5.6 / 5.6 / 5.2 | 100.0% | – | 0.92 |
| 300 | elastic, as shipped | ok (1.8% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.6 / 5.7; mint 5.5 / 171; trade 5.7 / 221 | 5.6 / 5.6 / 5.2 | 100.0% | – | 0.79 |
| 300 | central, 1,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.8 / 209; mint 5.8 / 212; trade 6.0 / 209 | 6.2 / 6.2 / 5.3 | 100.0% | – | 0.62 |
| 300 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 2.7 / 208; mint 4.8 / 209; trade 4.8 / 209 | 4.9 / 5.0 / 4.2 | 100.0% | – | 0.61 |
| 300 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 102 / 293; mint 5.6 / 283; trade 105 / 297 | 5.7 / 105 / 3.7 | 100.0% | – | 0.63 |
| 3000 | elastic, tuned | ok (4.4% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.9 / 8.0; mint 5.8 / 181; trade 9.4 / 484 | 6.0 / 6.0 / 4.4 | 100.0% | – | 0.57 |
| 3000 | elastic, as shipped | ok (3.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.7 / 7.4; mint 5.6 / 167; trade 7.6 / 213 | 5.8 / 5.8 / 4.1 | 100.0% | – | 0.56 |
| 3000 | central, 1,000/s | **33.6% answered** (0.0% of trades refused as "unknown item") | 33.6% | 40.3% | item 1003 / 1209; mint 1006 / 1213; trade 1006 / 1211 | 1006 / 1006 / 1006 | 49.4% | – | 0.30 |
| 3000 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 2.7 / 209; mint 5.7 / 210; trade 5.9 / 211 | 6.0 / 6.0 / 2.7 | 100.0% | – | 0.31 |
| 3000 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 106 / 307; mint 6.0 / 548; trade 108 / 312 | 5.8 / 117 / 3.6 | 100.0% | – | 0.59 |

### promo code

Standard design: one writer with a read cache of 0.5 s per region; at 3,000/s, objects by hash of the user, each with a part of the stock.

| load | system | rule and answers | answered | first 5 s | latency by method | claim p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 300 | elastic, tuned | ok | 100.0% | 100.0% | claim 6.2 / 213; left 3.5 / 4.3 | 6.2 / 6.1 / 6.3 | 100.0% | – | 0.85 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | claim 5.7 / 211; left 3.8 / 211 | 6.2 / 6.1 / 4.2 | 100.0% | – | 0.56 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | claim 4.7 / 209; left 2.7 / 207 | 4.9 / 4.9 / 2.8 | 100.0% | – | 0.55 |
| 300 | standard design | ok | 100.0% | 100.0% | claim 5.7 / 210; left 3.5 / 4.3 | 6.0 / 5.9 / 4.0 | 100.0% | – | 0.56 |
| 3000 | elastic, tuned | **63.3% answered** | 63.3% | 68.3% | claim 1006 / 1211; left 9.2 / 255 | 1006 / 1006 / 1007 | 77.2% | – | 0.33 |
| 3000 | central, 1,000/s | **33.3% answered** | 33.3% | 40.2% | claim 1006 / 1211; left 1003 / 1209 | 1006 / 1006 / 1006 | 55.2% | – | 0.31 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | claim 5.5 / 210; left 2.7 / 207 | 5.9 / 5.9 / 2.7 | 100.0% | – | 0.26 |
| 3000 | standard design | ok | 100.0% | 100.0% | claim 6.4 / 211; left 4.4 / 210 | 7.0 / 7.0 / 4.3 | 100.0% | – | 0.53 |
