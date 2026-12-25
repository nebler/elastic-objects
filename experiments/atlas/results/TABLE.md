# Results

Written by `npm run table`. Simulated latencies in ms (p50 / p99) after the first 5 s, modelled dollars per million calls. Medians of the seeds. The rule of the verdict is at the top of `src/table.ts`.

| workload | load | verdict | against central | against the standard design |
|---|---|---|---|---|
| reactions | 10/s | **lose** | tie. Better: react p50 5.5 against 106 ms, react p99 6.0 against 222 ms, totals p50 3.5 against 101 ms, totals p99 48 against 217 ms. Worse: $ per million 1.9 against 0.6 | lose. Worse: totals p99 48 against 3.9 ms |
| reactions | 300/s | **tie** | win. Better: react p50 5.6 against 106 ms, react p99 7.7 against 220 ms, totals p50 3.6 against 103 ms, totals p99 6.0 against 218 ms | tie |
| reactions | 3000/s | **tie** | win. Better: the other fails: 33.4% answered | tie |
| auction | 10/s | **lose** | tie. Better: view p50 3.5 against 102 ms, view p99 134 against 216 ms. Worse: bid p99 495 against 216 ms, $ per million 1.3 against 0.2 | lose. Worse: bid p99 495 against 218 ms, $ per million 1.3 against 0.3 |
| auction | 300/s | **win** | win. Better: bid p50 5.7 against 100 ms, view p50 3.5 against 105 ms, view p99 4.8 against 218 ms | win. Better: bid p50 5.7 against 100 ms |
| auction | 3000/s | **tie** | win. Better: the other fails: 33.5% answered | tie. Better: bid p50 7.2 against 105 ms. Worse: bid p99 385 against 218 ms |
| leaderboard | 10/s | **lose** | tie. Better: submit p50 5.5 against 105 ms, submit p99 6.0 against 218 ms, top p50 4.5 against 102 ms, top p99 45 against 219 ms. Worse: $ per million 1.8 against 0.6 | lose. Worse: top p99 45 against 3.9 ms |
| leaderboard | 300/s | **tie** | win. Better: submit p50 5.0 against 105 ms, submit p99 8.0 against 219 ms, top p50 4.6 against 103 ms, top p99 7.5 against 218 ms | tie |
| leaderboard | 3000/s | **tie** | win. Better: the other fails: 33.5% answered | tie |
| rate limit | 10/s | **tie** | tie. Better: take p50 25 against 103 ms. Worse: take p99 706 against 218 ms, $ per million 3.5 against 0.2, served 89% against 100% | tie. Better: served 89% against 74%. Worse: take p50 25 against 3.5 ms, take p99 706 against 3.9 ms, $ per million 3.5 against 0.4 |
| rate limit | 300/s | **lose** | tie. Better: take p50 7.1 against 105 ms. Worse: take p99 726 against 218 ms, served 98% against 100% | lose. Worse: take p99 726 against 4.8 ms |
| rate limit | 3000/s | **tie** | win. Better: the other fails: 33.5% answered | tie. Better: served 98% against 95%. Worse: take p99 846 against 6.5 ms |
| ad pacing | 10/s | **lose** | tie. Better: status p50 3.5 against 94 ms, status p99 4.6 against 217 ms. Worse: spend p99 999 against 218 ms, $ per million 3.9 against 0.8 | lose. Worse: spend p50 127 against 5.4 ms, spend p99 999 against 5.9 ms, $ per million 3.9 against 1.1 |
| ad pacing | 300/s | **lose** | tie. Better: status p50 3.5 against 103 ms, status p99 6.2 against 219 ms. Worse: spend p99 933 against 220 ms | lose. Worse: spend p50 91 against 5.4 ms, spend p99 933 against 7.9 ms |
| ad pacing | 3000/s | **lose** | tie. Worse: 97.8% answered | lose. Worse: 97.8% answered |
| game economy | 10/s | **tie** | tie. Better: item p50 3.5 against 104 ms, mint p50 5.6 against 105 ms. Worse: mint p99 544 against 217 ms, trade p99 537 against 221 ms, $ per million 2.7 against 0.6 | tie. Better: item p50 3.5 against 93 ms, item p99 178 against 299 ms. Worse: mint p99 544 against 263 ms, trade p50 103 against 5.8 ms, trade p99 537 against 297 ms, $ per million 2.7 against 0.6 |
| game economy | 300/s | **tie** | tie. Better: item p50 3.5 against 104 ms, item p99 5.5 against 218 ms, mint p50 5.5 against 105 ms, trade p50 7.2 against 107 ms. Worse: trade p99 526 against 220 ms | tie. Better: item p50 3.5 against 90 ms, item p99 5.5 against 300 ms, trade p50 7.2 against 95 ms. Worse: trade p99 526 against 301 ms |
| game economy | 3000/s | **win** | win. Better: the other fails: 33.7% answered | win. Better: item p50 3.8 against 97 ms, item p99 7.8 against 301 ms, trade p50 8.1 against 99 ms |
| presence | 10/s | **lose** | tie. Better: beat p50 5.5 against 102 ms, beat p99 6.0 against 216 ms, leave p50 5.5 against 105 ms, leave p99 5.9 against 211 ms, online p50 3.5 against 103 ms, online p99 5.3 against 217 ms. Worse: $ per million 2.7 against 0.2 | lose. Worse: $ per million 2.7 against 1.3 |
| presence | 300/s | **tie** | win. Better: beat p50 5.6 against 104 ms, beat p99 8.1 against 218 ms, leave p50 5.6 against 106 ms, leave p99 7.9 against 216 ms, online p50 4.5 against 106 ms, online p99 6.9 against 217 ms | tie |
| presence | 3000/s | **lose** | win. Better: the other fails: 33.4% answered | lose. Worse: beat p50 25 against 3.5 ms, beat p99 879 against 4.6 ms, leave p50 24 against 3.6 ms, leave p99 887 against 5.0 ms, online p50 46 against 3.6 ms, online p99 910 against 5.1 ms |
| promo code | 10/s | **lose** | tie. Better: left p50 3.5 against 105 ms. Worse: claim p99 556 against 219 ms, $ per million 2.5 against 0.6 | lose. Worse: claim p99 556 against 219 ms, $ per million 2.5 against 0.6 |
| promo code | 300/s | **win** | win. Better: claim p50 6.5 against 105 ms, left p50 3.5 against 104 ms, left p99 4.3 against 218 ms | win. Better: claim p50 6.5 against 105 ms |
| promo code | 3000/s | **lose** | tie. Worse: 63.0% answered | lose. Worse: 63.0% answered |
| credits wallet | 10/s | **lose** | tie. Better: balance p50 3.5 against 105 ms, balance p99 4.0 against 216 ms, debit p50 5.6 against 105 ms. Worse: debit p99 584 against 219 ms, $ per million 3.2 against 1.0 | lose. Worse: debit p99 584 against 214 ms, $ per million 3.2 against 1.9 |
| credits wallet | 300/s | **lose** | tie. Better: balance p50 3.6 against 105 ms, balance p99 6.7 against 219 ms, debit p50 5.6 against 106 ms. Worse: debit p99 579 against 220 ms | lose. Worse: debit p99 579 against 210 ms |
| credits wallet | 3000/s | **tie** | tie. Worse: 98.6% answered | tie. Worse: 98.6% answered |

## Numbers

### reactions

Standard design: static shards per region, rolled up twice a second.

| load | system | rule and answers | answered | first 5 s | latency by method | react p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | react 5.5 / 6.0; totals 3.5 / 48 | 5.5 / 5.5 / 5.5 | – | 0.2% | 1.89 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | react 5.6 / 210; totals 3.7 / 209 | 5.7 / 110 / 5.5 | – | 0.0% | 1.69 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | react 106 / 222; totals 101 / 217 | 5.6 / 112 / 177 | – | 0.0% | 0.63 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | react 105 / 219; totals 100 / 216 | 4.7 / 111 / 176 | – | 0.0% | 0.63 |
| 10 | standard design | ok | 100.0% | 100.0% | react 5.5 / 5.9; totals 3.5 / 3.9 | 5.5 / 5.5 / 5.5 | – | 2.0% | 1.45 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | react 5.6 / 7.7; totals 3.6 / 6.0 | 5.6 / 5.6 / 5.5 | – | 0.0% | 0.74 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | react 106 / 220; totals 103 / 218 | 6.0 / 103 / 182 | – | 0.0% | 0.62 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | react 105 / 219; totals 102 / 217 | 4.8 / 103 / 181 | – | 0.0% | 0.61 |
| 300 | standard design | ok | 100.0% | 100.0% | react 5.5 / 7.8; totals 3.5 / 4.8 | 5.6 / 5.5 / 5.5 | – | 0.0% | 0.66 |
| 3000 | elastic, tuned | ok | 100.0% | 100.0% | react 5.8 / 9.8; totals 3.9 / 8.4 | 5.9 / 5.9 / 5.8 | – | 0.0% | 0.65 |
| 3000 | central, 1,000/s | **33.4% answered** | 33.4% | 40.0% | react 1111 / 1220; totals 1108 / 1218 | 1006 / 1103 / 1182 | – | 0.0% | 0.29 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | react 110 / 220; totals 107 / 217 | 5.9 / 104 / 181 | – | 0.0% | 0.31 |
| 3000 | standard design | ok | 100.0% | 100.0% | react 5.7 / 9.2; totals 3.6 / 6.5 | 5.8 / 5.7 / 5.7 | – | 0.2% | 0.62 |

### auction

Standard design: one writer, reads from a regional cache of 0.5 s.

| load | system | rule and answers | answered | first 5 s | latency by method | bid p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok (82% of bids in time were high enough) | 100.0% | 100.0% | bid 108 / 495; view 3.5 / 134 | 99 / 100 / 190 | – | 0.0% | 1.30 |
| 10 | elastic, as shipped | ok (85% of bids in time were high enough) | 100.0% | 100.0% | bid 106 / 532; view 3.6 / 286 | 99 / 117 / 179 | – | 0.0% | 0.94 |
| 10 | central, 1,000/s | ok (88% of bids in time were high enough) | 100.0% | 100.0% | bid 107 / 216; view 102 / 216 | 5.7 / 105 / 184 | – | 0.0% | 0.23 |
| 10 | central, 20,000/s | ok (88% of bids in time were high enough) | 100.0% | 100.0% | bid 106 / 215; view 101 / 215 | 4.7 / 104 / 183 | – | 0.0% | 0.22 |
| 10 | standard design | ok (85% of bids in time were high enough) | 100.0% | 100.0% | bid 105 / 218; view 3.5 / 194 | 5.6 / 95 / 182 | – | 0.0% | 0.28 |
| 300 | elastic, tuned | ok (66% of bids in time were high enough) | 100.0% | 100.0% | bid 5.7 / 301; view 3.5 / 4.8 | 5.7 / 5.9 / 5.6 | – | 0.0% | 0.31 |
| 300 | central, 1,000/s | ok (58% of bids in time were high enough) | 100.0% | 100.0% | bid 100 / 218; view 105 / 218 | 5.7 / 101 / 182 | – | 0.0% | 0.20 |
| 300 | central, 20,000/s | ok (58% of bids in time were high enough) | 100.0% | 100.0% | bid 100 / 216; view 103 / 217 | 4.7 / 98 / 180 | – | 0.0% | 0.20 |
| 300 | standard design | ok (54% of bids in time were high enough) | 100.0% | 100.0% | bid 100 / 218; view 3.5 / 4.8 | 5.6 / 99 / 181 | – | 0.0% | 0.20 |
| 3000 | elastic, tuned | ok (38% of bids in time were high enough) | 100.0% | 100.0% | bid 7.2 / 385; view 3.7 / 7.1 | 6.7 / 99 / 6.7 | – | 0.0% | 0.25 |
| 3000 | central, 1,000/s | **33.5% answered** (6% of bids in time were high enough) | 33.5% | 39.8% | bid 1105 / 1218; view 1108 / 1218 | 1003 / 1103 / 1179 | – | 0.0% | 0.15 |
| 3000 | central, 20,000/s | ok (36% of bids in time were high enough) | 100.0% | 100.0% | bid 104 / 217; view 108 / 217 | 4.7 / 101 / 178 | – | 0.0% | 0.18 |
| 3000 | standard design | ok (32% of bids in time were high enough) | 100.0% | 100.0% | bid 105 / 218; view 3.6 / 6.2 | 5.7 / 102 / 180 | – | 0.0% | 0.18 |

### leaderboard

Standard design: static shards per region, rolled up twice a second.

| load | system | rule and answers | answered | first 5 s | latency by method | submit p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | submit 5.5 / 6.0; top 4.5 / 45 | 5.5 / 5.4 / 5.5 | – | 0.0% | 1.84 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | submit 5.6 / 206; top 4.6 / 205 | 5.6 / 95 / 5.6 | – | 0.0% | 1.63 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | submit 105 / 218; top 102 / 219 | 5.6 / 101 / 180 | – | 0.0% | 0.60 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | submit 104 / 217; top 101 / 218 | 4.6 / 100 / 179 | – | 0.0% | 0.60 |
| 10 | standard design | ok | 100.0% | 100.0% | submit 5.5 / 5.9; top 3.5 / 3.9 | 5.5 / 5.5 / 5.5 | – | 0.2% | 1.46 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | submit 5.0 / 8.0; top 4.6 / 7.5 | 5.3 / 4.3 / 4.2 | – | 0.0% | 0.50 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | submit 105 / 219; top 103 / 218 | 5.6 / 102 / 180 | – | 0.0% | 0.39 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | submit 104 / 218; top 103 / 217 | 4.6 / 101 / 179 | – | 0.0% | 0.39 |
| 300 | standard design | ok | 100.0% | 100.0% | submit 5.4 / 7.3; top 3.5 / 4.8 | 5.4 / 5.4 / 5.3 | – | 0.1% | 0.51 |
| 3000 | elastic, tuned | ok | 100.0% | 89.1% | submit 4.3 / 12.8; top 4.8 / 13.5 | 4.5 / 4.3 / 4.2 | – | 0.0% | 0.34 |
| 3000 | central, 1,000/s | **33.5% answered** | 33.5% | 40.0% | submit 1108 / 1218; top 1108 / 1218 | 1005 / 1101 / 1180 | – | 0.0% | 0.21 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | submit 108 / 218; top 108 / 217 | 2.8 / 100 / 179 | – | 0.0% | 0.24 |
| 3000 | standard design | ok | 100.0% | 100.0% | submit 5.4 / 8.4; top 3.6 / 6.5 | 5.4 / 5.4 / 5.3 | – | 0.0% | 0.47 |

### rate limit

Standard design: a bucket per region, shares set by a controller each second.

| load | system | rule and answers | answered | first 5 s | latency by method | take p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | take 25 / 706 | 8.6 / 13.1 / 113 | 89.0% | – | 3.51 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | take 8.4 / 347 | 5.7 / 105 / 12.4 | 93.0% | – | 3.81 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | take 103 / 218 | 3.6 / 102 / 180 | 100.0% | – | 0.15 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | take 102 / 217 | 2.7 / 101 / 178 | 100.0% | – | 0.15 |
| 10 | standard design | ok | 100.0% | 100.0% | take 3.5 / 3.9 | 3.5 / 3.5 / 3.5 | 74.4% | – | 0.36 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | take 7.1 / 726 | 5.8 / 6.5 / 90 | 97.8% | – | 0.87 |
| 300 | elastic, as shipped | ok | 100.0% | 100.0% | take 6.3 / 688 | 6.2 / 6.2 / 6.5 | 97.7% | – | 0.98 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | take 105 / 218 | 3.8 / 101 / 180 | 100.0% | – | 0.15 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | take 103 / 217 | 2.7 / 101 / 179 | 100.0% | – | 0.15 |
| 300 | standard design | ok | 100.0% | 100.0% | take 3.5 / 4.8 | 3.5 / 3.5 / 3.5 | 96.3% | – | 0.16 |
| 3000 | elastic, tuned | ok | 100.0% | 100.0% | take 8.1 / 846 | 7.1 / 8.3 / 46 | 97.7% | – | 0.64 |
| 3000 | elastic, as shipped | ok | 100.0% | 100.0% | take 7.4 / 945 | 7.0 / 7.5 / 7.6 | 97.5% | – | 0.69 |
| 3000 | central, 1,000/s | **33.5% answered** | 33.5% | 40.4% | take 1108 / 1218 | 1003 / 1101 / 1179 | 43.2% | – | 0.15 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | take 108 / 217 | 2.7 / 100 / 178 | 100.0% | – | 0.15 |
| 3000 | standard design | ok | 100.0% | 100.0% | take 3.6 / 6.5 | 3.7 / 3.6 / 3.7 | 95.2% | – | 0.15 |

### ad pacing

Standard design: a budget per region, shares set by a controller each second.

| load | system | rule and answers | answered | first 5 s | latency by method | spend p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | spend 127 / 999; status 3.5 / 4.6 | 73 / 171 / 225 | 100.0% | – | 3.88 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | spend 114 / 1217; status 3.5 / 209 | 35 / 207 / 267 | 100.0% | – | 5.29 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | spend 103 / 218; status 94 / 217 | 5.6 / 102 / 181 | 100.0% | – | 0.83 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | spend 102 / 217; status 93 / 216 | 4.6 / 101 / 180 | 100.0% | – | 0.83 |
| 10 | standard design | ok | 100.0% | 100.0% | spend 5.4 / 5.9; status 3.5 / 4.0 | 5.4 / 5.3 / 5.4 | 99.1% | – | 1.14 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | spend 91 / 933; status 3.5 / 6.2 | 14.9 / 7.0 / 207 | 99.8% | – | 0.81 |
| 300 | elastic, as shipped | ok | 100.0% | 100.0% | spend 151 / 1119; status 3.6 / 6.2 | 27 / 157 / 231 | 100.0% | – | 0.88 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | spend 106 / 220; status 103 / 219 | 6.2 / 104 / 181 | 100.0% | – | 0.77 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | spend 105 / 218; status 105 / 217 | 5.0 / 103 / 180 | 100.0% | – | 0.75 |
| 300 | standard design | ok | 100.0% | 100.0% | spend 5.4 / 7.9; status 3.5 / 4.8 | 5.5 / 5.4 / 5.5 | 99.9% | – | 0.82 |
| 3000 | elastic, tuned | **97.8% answered** | 97.8% | 100.0% | spend 557 / 2510; status 4.7 / 471 | 919 / 561 / 555 | 100.0% | – | 0.50 |
| 3000 | elastic, as shipped | **95.4% answered** | 95.4% | 99.9% | spend 703 / 3624; status 5.2 / 514 | 902 / 276 / 974 | 100.0% | – | 0.49 |
| 3000 | central, 1,000/s | **33.5% answered** | 33.5% | 39.9% | spend 1110 / 1220; status 1107 / 1217 | 1006 / 1103 / 1182 | 49.3% | – | 0.32 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | spend 110 / 219; status 107 / 217 | 5.7 / 102 / 180 | 100.0% | – | 0.27 |
| 3000 | standard design | ok | 100.0% | 100.0% | spend 5.6 / 9.2; status 3.6 / 6.3 | 5.6 / 5.5 / 5.6 | 100.0% | – | 0.73 |

### game economy

Standard design: stock split over regional objects that keep their own items; when empty, ask the next one.

| load | system | rule and answers | answered | first 5 s | latency by method | mint p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok (1.1% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 178; mint 5.6 / 544; trade 103 / 537 | 5.5 / 5.6 / 8.9 | 100.0% | – | 2.71 |
| 10 | elastic, as shipped | ok (0.8% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.6 / 259; mint 5.8 / 455; trade 93 / 492 | 5.6 / 6.8 / 9.1 | 100.0% | – | 2.37 |
| 10 | central, 1,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 104 / 216; mint 105 / 217; trade 104 / 221 | 5.6 / 108 / 182 | 100.0% | – | 0.64 |
| 10 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 103 / 215; mint 104 / 216; trade 103 / 220 | 4.7 / 105 / 181 | 100.0% | – | 0.63 |
| 10 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 93 / 299; mint 5.4 / 263; trade 5.8 / 297 | 5.6 / 5.6 / 3.7 | 100.0% | – | 0.64 |
| 300 | elastic, tuned | ok (2.7% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 5.5; mint 5.5 / 290; trade 7.2 / 526 | 5.6 / 5.5 / 5.3 | 100.0% | – | 0.90 |
| 300 | elastic, as shipped | ok (2.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.5 / 5.6; mint 5.5 / 521; trade 5.8 / 535 | 5.6 / 5.5 / 5.4 | 100.0% | – | 0.84 |
| 300 | central, 1,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 104 / 218; mint 105 / 219; trade 107 / 220 | 6.2 / 104 / 181 | 100.0% | – | 0.62 |
| 300 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 103 / 217; mint 104 / 218; trade 106 / 218 | 4.9 / 103 / 179 | 100.0% | – | 0.61 |
| 300 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 90 / 300; mint 5.5 / 277; trade 95 / 301 | 5.7 / 6.1 / 3.7 | 100.0% | – | 0.63 |
| 3000 | elastic, tuned | ok (4.1% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.8 / 8.1; mint 5.8 / 520; trade 43 / 474 | 6.0 / 5.9 / 4.5 | 100.0% | – | 0.58 |
| 3000 | elastic, as shipped | ok (3.5% of trades refused as "unknown item") | 100.0% | 100.0% | item 3.8 / 7.8; mint 5.7 / 235; trade 8.1 / 371 | 5.8 / 5.8 / 4.4 | 100.0% | – | 0.58 |
| 3000 | central, 1,000/s | **33.7% answered** (0.0% of trades refused as "unknown item") | 33.7% | 40.3% | item 1108 / 1218; mint 1110 / 1220; trade 1111 / 1220 | 1006 / 1103 / 1182 | 49.6% | – | 0.30 |
| 3000 | central, 20,000/s | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 108 / 217; mint 110 / 219; trade 111 / 220 | 6.0 / 103 / 179 | 100.0% | – | 0.31 |
| 3000 | standard design | ok (0.0% of trades refused as "unknown item") | 100.0% | 100.0% | item 97 / 301; mint 5.6 / 282; trade 99 / 303 | 5.8 / 8.0 / 3.7 | 100.0% | – | 0.59 |

### presence

Standard design: a member list per region in memory, counts rolled up twice a second.

| load | system | rule and answers | answered | first 5 s | latency by method | beat p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok (count off by 2.3% at the 95th percentile) | 100.0% | 100.0% | beat 5.5 / 6.0; leave 5.5 / 5.9; online 3.5 / 5.3 | 5.5 / 5.5 / 5.5 | – | – | 2.65 |
| 10 | elastic, as shipped | ok (count off by 2.2% at the 95th percentile) | 100.0% | 100.0% | beat 5.6 / 209; leave 5.7 / 191; online 3.6 / 198 | 5.6 / 108 / 5.6 | – | – | 2.49 |
| 10 | central, 1,000/s | ok (count off by 2.2% at the 95th percentile) | 100.0% | 100.0% | beat 102 / 216; leave 105 / 211; online 103 / 217 | 3.6 / 106 / 179 | – | – | 0.15 |
| 10 | central, 20,000/s | ok (count off by 2.2% at the 95th percentile) | 100.0% | 100.0% | beat 101 / 215; leave 104 / 210; online 102 / 216 | 2.7 / 105 / 179 | – | – | 0.15 |
| 10 | standard design | ok (count off by 4.3% at the 95th percentile) | 100.0% | 100.0% | beat 3.5 / 3.9; leave 3.6 / 3.9; online 3.5 / 3.9 | 3.5 / 3.5 / 3.5 | – | – | 1.32 |
| 300 | elastic, tuned | ok (count off by 1.8% at the 95th percentile) | 100.0% | 100.0% | beat 5.6 / 8.1; leave 5.6 / 7.9; online 4.5 / 6.9 | 5.6 / 5.6 / 5.6 | – | – | 1.15 |
| 300 | central, 1,000/s | ok (count off by 1.0% at the 95th percentile) | 100.0% | 100.0% | beat 104 / 218; leave 106 / 216; online 106 / 217 | 3.8 / 101 / 179 | – | – | 0.15 |
| 300 | central, 20,000/s | ok (count off by 1.0% at the 95th percentile) | 100.0% | 100.0% | beat 103 / 217; leave 104 / 219; online 103 / 216 | 2.7 / 100 / 179 | – | – | 0.15 |
| 300 | standard design | ok (count off by 4.9% at the 95th percentile) | 100.0% | 100.0% | beat 3.5 / 4.9; leave 3.5 / 4.6; online 3.5 / 4.9 | 3.5 / 3.5 / 3.5 | – | – | 0.19 |
| 3000 | elastic, tuned | ok (count off by 3.0% at the 95th percentile) | 100.0% | 67.7% | beat 25 / 879; leave 24 / 887; online 46 / 910 | 84 / 12.7 / 30 | – | – | 0.87 |
| 3000 | central, 1,000/s | **33.4% answered** (count off by 3.0% at the 95th percentile) | 33.4% | 40.0% | beat 1108 / 1218; leave 1110 / 1217; online 1109 / 1218 | 1003 / 1100 / 1179 | – | – | 0.15 |
| 3000 | central, 20,000/s | ok (count off by 1.5% at the 95th percentile) | 100.0% | 100.0% | beat 107 / 217; leave 107 / 217; online 107 / 217 | 2.7 / 100 / 178 | – | – | 0.15 |
| 3000 | standard design | ok (count off by 5.8% at the 95th percentile) | 100.0% | 100.0% | beat 3.5 / 4.6; leave 3.6 / 5.0; online 3.6 / 5.1 | 3.5 / 3.5 / 3.5 | – | – | 0.16 |

### promo code

Standard design: one writer with a read cache of 0.5 s per region; at 3,000/s, objects by hash of the user, each with a part of the stock.

| load | system | rule and answers | answered | first 5 s | latency by method | claim p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | claim 97 / 556; left 3.5 / 221 | 5.8 / 114 / 170 | 100.0% | – | 2.52 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | claim 102 / 569; left 3.6 / 301 | 92 / 113 / 163 | 100.0% | – | 2.12 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | claim 103 / 219; left 105 / 218 | 5.6 / 106 / 179 | 100.0% | – | 0.58 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | claim 102 / 218; left 104 / 216 | 4.6 / 105 / 178 | 100.0% | – | 0.58 |
| 10 | standard design | ok | 100.0% | 100.0% | claim 102 / 219; left 3.7 / 210 | 5.6 / 104 / 177 | 100.0% | – | 0.62 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | claim 6.5 / 313; left 3.5 / 4.3 | 6.2 / 95 / 6.3 | 100.0% | – | 0.87 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | claim 105 / 219; left 104 / 218 | 6.2 / 103 / 180 | 100.0% | – | 0.56 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | claim 104 / 218; left 103 / 216 | 4.9 / 102 / 179 | 100.0% | – | 0.55 |
| 300 | standard design | ok | 100.0% | 100.0% | claim 105 / 218; left 3.5 / 4.3 | 6.0 / 103 / 180 | 100.0% | – | 0.56 |
| 3000 | elastic, tuned | **63.0% answered** | 63.0% | 68.3% | claim 1007 / 1775; left 101 / 256 | 1006 / 1103 / 1007 | 76.6% | – | 0.34 |
| 3000 | central, 1,000/s | **33.4% answered** | 33.4% | 40.2% | claim 1111 / 1220; left 1107 / 1218 | 1006 / 1103 / 1181 | 55.4% | – | 0.31 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | claim 109 / 218; left 107 / 217 | 5.9 / 103 / 179 | 100.0% | – | 0.26 |
| 3000 | standard design | ok | 100.0% | 100.0% | claim 111 / 220; left 109 / 219 | 7.0 / 104 / 180 | 100.0% | – | 0.53 |

### credits wallet

Standard design: one balance; far from empty, a region accepts alone and reports twice a second.

| load | system | rule and answers | answered | first 5 s | latency by method | debit p50 before / during / after the move | served | stale reads | $ per million |
|---|---|---|---|---|---|---|---|---|---|
| 10 | elastic, tuned | ok | 100.0% | 100.0% | balance 3.5 / 4.0; debit 5.6 / 584 | 5.5 / 5.5 / 5.6 | 100.0% | – | 3.25 |
| 10 | elastic, as shipped | ok | 100.0% | 100.0% | balance 3.6 / 280; debit 5.7 / 470 | 5.6 / 5.9 / 5.7 | 100.0% | – | 3.66 |
| 10 | central, 1,000/s | ok | 100.0% | 100.0% | balance 105 / 216; debit 105 / 219 | 5.6 / 102 / 180 | 100.0% | – | 1.00 |
| 10 | central, 20,000/s | ok | 100.0% | 100.0% | balance 104 / 215; debit 104 / 218 | 4.7 / 101 / 179 | 100.0% | – | 1.00 |
| 10 | standard design | ok | 100.0% | 100.0% | balance 3.5 / 3.9; debit 5.5 / 214 | 5.5 / 5.5 / 5.5 | 100.0% | – | 1.95 |
| 300 | elastic, tuned | ok | 100.0% | 100.0% | balance 3.6 / 6.7; debit 5.6 / 579 | 5.6 / 5.6 / 5.7 | 100.0% | – | 1.09 |
| 300 | elastic, as shipped | ok | 100.0% | 100.0% | balance 3.6 / 6.8; debit 5.6 / 690 | 5.6 / 5.6 / 5.7 | 100.0% | – | 1.17 |
| 300 | central, 1,000/s | ok | 100.0% | 100.0% | balance 105 / 219; debit 106 / 220 | 6.7 / 104 / 181 | 100.0% | – | 0.91 |
| 300 | central, 20,000/s | ok | 100.0% | 100.0% | balance 103 / 217; debit 105 / 219 | 5.4 / 103 / 180 | 100.0% | – | 0.88 |
| 300 | standard design | ok | 100.0% | 100.0% | balance 3.5 / 4.9; debit 5.6 / 210 | 5.6 / 5.6 / 5.6 | 100.0% | – | 0.99 |
| 3000 | elastic, tuned | **98.6% answered** | 98.6% | 100.0% | balance 4.4 / 265; debit 6.6 / 1882 | 6.4 / 6.4 / 7.6 | 100.0% | – | 0.83 |
| 3000 | elastic, as shipped | **97.9% answered** | 97.9% | 100.0% | balance 4.5 / 306; debit 6.7 / 2306 | 6.3 / 6.3 / 8.0 | 100.0% | – | 0.84 |
| 3000 | central, 1,000/s | **33.4% answered** | 33.4% | 39.8% | balance 1108 / 1216; debit 1111 / 1220 | 1006 / 1103 / 1181 | 38.3% | – | 0.32 |
| 3000 | central, 20,000/s | ok | 100.0% | 100.0% | balance 107 / 217; debit 110 / 220 | 6.0 / 103 / 181 | 100.0% | – | 0.30 |
| 3000 | standard design | **92.4% answered** | 92.4% | 100.0% | balance 3.6 / 6.6; debit 6.2 / 1208 | 6.1 / 5.9 / 6.6 | 99.3% | – | 0.86 |
