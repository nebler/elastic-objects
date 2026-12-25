# Results: demand moves

Written by `npm run table`. Simulated latency in ms, modelled dollars. Medians of the seeds. Verdicts are for the elastic object, by the atlas's rule.

| workload | load | atlas | with "both" as one more rival | mover | replicas | both | fast mover | fast replicas | fast both | parts |
|---|---|---|---|---|---|---|---|---|---|---|
| reactions | 10/s | lose | **lose** | tie | tie | tie | – | – | – | – |
| reactions | 300/s | tie | **tie** | win | win | win | – | – | – | – |
| reactions | 3000/s | tie | **tie** | win | win | win | – | – | win | – |
| auction | 10/s | lose | **lose** | tie | lose | lose | – | – | – | – |
| auction | 300/s | win | **tie** | win | win | tie | – | – | – | – |
| auction | 3000/s | tie | **tie** | win | tie | tie | win | tie | tie | – |
| leaderboard | 10/s | lose | **lose** | tie | tie | tie | – | – | – | – |
| leaderboard | 300/s | tie | **tie** | win | win | win | – | – | – | – |
| leaderboard | 3000/s | tie | **tie** | win | win | win | – | – | – | – |
| rate limit | 10/s | tie | **lose** | lose | – | – | – | – | – | – |
| rate limit | 300/s | lose | **lose** | lose | – | – | – | – | – | – |
| rate limit | 3000/s | tie | **tie** | win | – | – | lose | – | – | – |
| ad pacing | 10/s | lose | **lose** | tie | lose | lose | – | – | – | – |
| ad pacing | 300/s | lose | **lose** | tie | lose | lose | – | – | – | – |
| ad pacing | 3000/s | lose | **lose** | tie | tie | tie | – | – | lose | – |
| game economy | 10/s | tie | **lose** | tie | tie | lose | – | – | – | – |
| game economy | 300/s | tie | **lose** | tie | tie | lose | – | – | – | – |
| game economy | 3000/s | win | **win** | win | win | win | – | – | tie | win |
| presence | 10/s | lose | **lose** | tie | tie | tie | – | – | – | – |
| presence | 300/s | tie | **tie** | win | win | win | – | – | – | – |
| presence | 3000/s | lose | **lose** | win | win | win | – | – | – | – |
| promo code | 10/s | lose | **lose** | lose | lose | lose | – | – | – | – |
| promo code | 300/s | win | **tie** | win | win | tie | – | – | – | – |
| promo code | 3000/s | lose | **lose** | tie | tie | tie | – | – | tie | lose |
| credits wallet | 10/s | lose | **lose** | tie | tie | lose | – | – | – | – |
| credits wallet | 300/s | lose | **lose** | tie | tie | lose | – | – | – | – |
| credits wallet | 3000/s | tie | **tie** | tie | tie | tie | tie | – | lose | – |

## Why

- reactions 10/s against mover: **tie**. Better: react p99 6.0 against 299 ms, totals p99 48 against 296 ms. Worse: $ per million 1.9 against 0.6.
- reactions 10/s against replicas: **tie**. Better: react p50 5.5 against 104 ms, react p99 6.0 against 221 ms. Worse: totals p99 48 against 3.9 ms.
- reactions 10/s against both: **tie**. Better: react p99 6.0 against 299 ms. Worse: totals p99 48 against 3.9 ms.
- reactions 300/s against mover: **win**. Better: react p99 7.7 against 308 ms, totals p99 6.0 against 303 ms.
- reactions 300/s against replicas: **win**. Better: react p50 5.6 against 107 ms, react p99 7.7 against 220 ms.
- reactions 300/s against both: **win**. Better: react p99 7.7 against 305 ms.
- reactions 3000/s against mover: **win**. Better: the other fails: 33.1% answered.
- reactions 3000/s against replicas: **win**. Better: the other fails: 83.4% answered.
- reactions 3000/s against both: **win**. Better: the other fails: 83.0% answered.
- reactions 3000/s against fast both: **win**. Better: react p99 6.7 against 386 ms.
- auction 10/s against mover: **tie**. Better: view p99 134 against 296 ms. Worse: bid p50 108 against 5.6 ms, bid p99 495 against 289 ms, $ per million 1.3 against 0.2.
- auction 10/s against replicas: **lose**. Worse: bid p99 495 against 215 ms, view p99 134 against 3.9 ms.
- auction 10/s against both: **lose**. Worse: bid p99 495 against 292 ms, view p99 134 against 3.9 ms.
- auction 300/s against mover: **win**. Better: view p99 4.8 against 304 ms.
- auction 300/s against replicas: **win**. Better: bid p50 5.7 against 101 ms.
- auction 300/s against both: **tie**.
- auction 3000/s against mover: **win**. Better: the other fails: 33.1% answered.
- auction 3000/s against replicas: **tie**. Better: bid p50 7.2 against 104 ms. Worse: bid p99 385 against 218 ms.
- auction 3000/s against both: **tie**.
- auction 3000/s against fast mover: **win**. Better: view p99 3.0 against 381 ms.
- auction 3000/s against fast replicas: **tie**. Better: bid p50 5.9 against 103 ms. Worse: bid p99 384 against 217 ms.
- auction 3000/s against fast both: **tie**.
- leaderboard 10/s against mover: **tie**. Better: submit p99 6.0 against 297 ms, top p99 45 against 295 ms. Worse: $ per million 1.8 against 0.6.
- leaderboard 10/s against replicas: **tie**. Better: submit p50 5.5 against 105 ms, submit p99 6.0 against 219 ms. Worse: top p99 45 against 3.9 ms.
- leaderboard 10/s against both: **tie**. Better: submit p99 6.0 against 305 ms. Worse: top p99 45 against 3.9 ms.
- leaderboard 300/s against mover: **win**. Better: submit p99 8.0 against 307 ms, top p99 7.5 against 303 ms.
- leaderboard 300/s against replicas: **win**. Better: submit p50 5.0 against 105 ms, submit p99 8.0 against 219 ms.
- leaderboard 300/s against both: **win**. Better: submit p99 8.0 against 304 ms.
- leaderboard 3000/s against mover: **win**. Better: the other fails: 33.1% answered.
- leaderboard 3000/s against replicas: **win**. Better: the other fails: 83.3% answered.
- leaderboard 3000/s against both: **win**. Better: the other fails: 83.0% answered.
- rate limit 10/s against mover: **lose**. Worse: $ per million 3.8 against 0.2, served 93% against 100%.
- rate limit 300/s against mover: **lose**. Worse: take p99 726 against 304 ms, served 98% against 100%.
- rate limit 3000/s against mover: **win**. Better: the other fails: 33.1% answered.
- rate limit 3000/s against fast mover: **lose**. Worse: take p99 770 against 381 ms.
- ad pacing 10/s against mover: **tie**. Better: status p99 4.6 against 294 ms. Worse: spend p50 127 against 5.6 ms, spend p99 999 against 296 ms, $ per million 3.9 against 0.8.
- ad pacing 10/s against replicas: **lose**. Worse: spend p99 999 against 217 ms, $ per million 3.9 against 1.2.
- ad pacing 10/s against both: **lose**. Worse: spend p50 127 against 5.6 ms, spend p99 999 against 298 ms, $ per million 3.9 against 1.3.
- ad pacing 300/s against mover: **tie**. Better: status p99 6.2 against 308 ms. Worse: spend p50 91 against 6.6 ms, spend p99 933 against 306 ms.
- ad pacing 300/s against replicas: **lose**. Worse: spend p99 933 against 220 ms.
- ad pacing 300/s against both: **lose**. Worse: spend p50 91 against 6.6 ms, spend p99 933 against 304 ms.
- ad pacing 3000/s against mover: **tie**. Worse: 97.8% answered.
- ad pacing 3000/s against replicas: **tie**. Worse: 97.8% answered.
- ad pacing 3000/s against both: **tie**. Worse: 97.8% answered.
- ad pacing 3000/s against fast both: **lose**. Worse: spend p50 59 against 6.3 ms, spend p99 925 against 382 ms.
- game economy 10/s against mover: **tie**. Better: item p99 178 against 291 ms. Worse: mint p99 544 against 298 ms, trade p50 103 against 5.7 ms, trade p99 537 against 300 ms, $ per million 2.7 against 0.6.
- game economy 10/s against replicas: **tie**. Better: mint p50 5.6 against 107 ms. Worse: item p99 178 against 3.9 ms, mint p99 544 against 220 ms, trade p99 537 against 219 ms, $ per million 2.7 against 1.0.
- game economy 10/s against both: **lose**. Worse: item p99 259 against 3.9 ms, trade p50 93 against 5.7 ms, trade p99 492 against 287 ms, $ per million 2.4 against 1.0.
- game economy 300/s against mover: **tie**. Better: item p99 5.5 against 304 ms. Worse: trade p99 526 against 304 ms.
- game economy 300/s against replicas: **tie**. Better: mint p50 5.5 against 105 ms, trade p50 7.2 against 106 ms. Worse: trade p99 526 against 220 ms.
- game economy 300/s against both: **lose**. Worse: trade p99 526 against 306 ms.
- game economy 3000/s against mover: **win**. Better: the other fails: 33.3% answered.
- game economy 3000/s against replicas: **win**. Better: the other fails: 73.7% answered.
- game economy 3000/s against both: **win**. Better: the other fails: 73.3% answered.
- game economy 3000/s against fast both: **tie**.
- game economy 3000/s against parts: **win**. Better: mint p99 235 against 419 ms.
- presence 10/s against mover: **tie**. Better: beat p99 6.0 against 299 ms, leave p99 5.9 against 263 ms, online p99 5.3 against 303 ms. Worse: $ per million 2.7 against 0.2.
- presence 10/s against replicas: **tie**. Better: beat p50 5.5 against 102 ms, beat p99 6.0 against 217 ms, leave p50 5.5 against 101 ms, leave p99 5.9 against 213 ms. Worse: $ per million 2.7 against 0.6.
- presence 10/s against both: **tie**. Better: beat p99 6.0 against 300 ms, leave p99 5.9 against 273 ms. Worse: $ per million 2.7 against 0.6.
- presence 300/s against mover: **win**. Better: beat p99 8.1 against 303 ms, leave p99 7.9 against 291 ms, online p99 6.9 against 300 ms.
- presence 300/s against replicas: **win**. Better: beat p50 5.6 against 104 ms, beat p99 8.1 against 218 ms, leave p50 5.6 against 105 ms, leave p99 7.9 against 217 ms.
- presence 300/s against both: **win**. Better: beat p99 8.1 against 304 ms, leave p99 7.9 against 296 ms.
- presence 3000/s against mover: **win**. Better: the other fails: 33.1% answered.
- presence 3000/s against replicas: **win**. Better: the other fails: 43.4% answered.
- presence 3000/s against both: **win**. Better: the other fails: 43.1% answered.
- promo code 10/s against mover: **lose**. Worse: claim p50 97 against 5.5 ms, claim p99 556 against 300 ms, $ per million 2.5 against 0.6.
- promo code 10/s against replicas: **lose**. Worse: claim p99 556 against 219 ms, left p99 221 against 3.9 ms, $ per million 2.5 against 0.9.
- promo code 10/s against both: **lose**. Worse: claim p50 97 against 5.6 ms, claim p99 556 against 303 ms, left p99 221 against 3.9 ms, $ per million 2.5 against 0.9.
- promo code 300/s against mover: **win**. Better: left p99 4.3 against 303 ms.
- promo code 300/s against replicas: **win**. Better: claim p50 6.5 against 105 ms.
- promo code 300/s against both: **tie**.
- promo code 3000/s against mover: **tie**. Worse: 63.0% answered.
- promo code 3000/s against replicas: **tie**. Worse: 63.0% answered.
- promo code 3000/s against both: **tie**. Worse: 63.0% answered.
- promo code 3000/s against fast both: **tie**.
- promo code 3000/s against parts: **lose**. Worse: 63.0% answered.
- credits wallet 10/s against mover: **tie**. Better: balance p99 4.0 against 287 ms. Worse: debit p99 584 against 298 ms, $ per million 3.2 against 1.0.
- credits wallet 10/s against replicas: **tie**. Better: debit p50 5.6 against 104 ms. Worse: debit p99 584 against 218 ms, $ per million 3.2 against 1.5.
- credits wallet 10/s against both: **lose**. Worse: debit p99 584 against 297 ms, $ per million 3.2 against 1.5.
- credits wallet 300/s against mover: **tie**. Better: balance p99 6.7 against 303 ms. Worse: debit p99 579 against 304 ms.
- credits wallet 300/s against replicas: **tie**. Better: debit p50 5.6 against 106 ms. Worse: debit p99 579 against 220 ms.
- credits wallet 300/s against both: **lose**. Worse: debit p99 579 against 305 ms.
- credits wallet 3000/s against mover: **tie**. Worse: 98.6% answered.
- credits wallet 3000/s against replicas: **tie**. Worse: 98.6% answered.
- credits wallet 3000/s against both: **tie**. Worse: 98.6% answered.
- credits wallet 3000/s against fast mover: **tie**. Better: balance p99 6.4 against 380 ms. Worse: debit p99 735 against 381 ms.
- credits wallet 3000/s against fast both: **lose**. Worse: debit p99 735 against 383 ms.

## Numbers

Latency by method: p50 / p90 / p99, mean. For the elastic object p90 and mean are from seed 1 in most rows; ? where I did not repeat the run.

| workload | load | system | rule and answers | latency | served | stale reads | $ per million | moves (seed 1) |
|---|---|---|---|---|---|---|---|---|
| reactions | 10 | elastic, tuned | ok | react 5.5 / 5.8 / 6.0, 5.4; totals 3.5 / 3.8 / 48, 4.1 | – | 0.2% | 1.89 | – |
| reactions | 10 | elastic, shipped | ok | react 5.6 / 111 / 210, 37; totals 3.7 / 110 / 209, 38 | – | 0.0% | 1.69 | – |
| reactions | 10 | mover | ok | react 5.6 / 222 / 299, 65; totals 3.7 / 217 / 296, 66 | – | 0.0% | 0.63 | 64.3s asia 208ms |
| reactions | 10 | replicas | ok | react 104 / 203 / 221, 102; totals 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 1.00 | – |
| reactions | 10 | both | ok | react 5.6 / 221 / 299, 66; totals 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 1.01 | 65.5s asia 180ms |
| reactions | 300 | elastic, tuned | ok | react 5.6 / 6.4 / 7.7, 5.6; totals 3.6 / 4.4 / 6.0, 3.7 | – | 0.0% | 0.74 | – |
| reactions | 300 | mover | ok | react 6.4 / 219 / 308, 71; totals 3.9 / 218 / 303, 69 | – | 0.0% | 0.62 | 35.4s asia 190ms |
| reactions | 300 | replicas | ok | react 107 / 203 / 220, 105; totals 3.5 / 3.8 / 4.5, 3.5 | – | 0.0% | 0.65 | – |
| reactions | 300 | both | ok | react 6.0 / 218 / 305, 70; totals 3.5 / 3.8 / 4.5, 3.5 | – | 0.0% | 0.65 | 35.4s asia 180ms |
| reactions | 3000 | elastic, tuned | ok | react 5.8 / 7.6 / 9.8, 6.2; totals 3.9 / 6.1 / 8.4, 4.4 | – | 0.0% | 0.65 | – |
| reactions | 3000 | elastic, fast elastic | ok | react 5.2 / 6.3 / 6.7, 5.2; totals 4.1 / 5.6 / 6.4, 4.0 | – | 0.0% | 0.45 | – |
| reactions | 3000 | mover | **33.1% answered** | react 1006 / 1223 / 2189, 1093; totals 1004 / 1219 / 2227, 1089 | – | 0.0% | 0.29 | 21.3s asia 181ms |
| reactions | 3000 | replicas | **83.4% answered** | react 1111 / 1203 / 1220, 1111; totals 3.5 / 4.0 / 5.0, 3.6 | – | 0.0% | 0.33 | – |
| reactions | 3000 | both | **83.0% answered** | react 1006 / 1238 / 2283, 1103; totals 3.5 / 4.0 / 5.0, 3.6 | – | 0.0% | 0.33 | 21.2s asia 181ms |
| reactions | 3000 | fast both | ok | react 6.3 / 220 / 386, 86; totals 2.6 / 2.8 / 3.0, 2.6 | – | 0.0% | 0.31 | 20.3s asia 217ms |
| auction | 10 | elastic, tuned | ok | bid 108 / 286 / 495, 132; view 3.5 / 3.8 / 134, 6.5 | – | 0.0% | 1.30 | – |
| auction | 10 | elastic, shipped | ok | bid 106 / 276 / 532, 125; view 3.6 / 193 / 286, 47 | – | 0.0% | 0.94 | – |
| auction | 10 | mover | ok | bid 5.6 / 213 / 289, 64; view 3.6 / 222 / 296, 63 | – | 0.0% | 0.23 | 64.2s asia 193ms |
| auction | 10 | replicas | ok | bid 107 / 204 / 215, 102; view 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 0.46 | – |
| auction | 10 | both | ok | bid 89 / 209 / 292, 87; view 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 0.47 | 90.8s asia 173ms |
| auction | 300 | elastic, tuned | ok | bid 5.7 / 212 / 301, 63; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.31 | – |
| auction | 300 | mover | ok | bid 5.9 / 207 / 309, 68; view 3.9 / 219 / 304, 69 | – | 0.0% | 0.21 | 35.1s asia 169ms |
| auction | 300 | replicas | ok | bid 101 / 198 / 216, 95; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.22 | – |
| auction | 300 | both | ok | bid 5.6 / 210 / 304, 66; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.23 | 34.8s asia 191ms |
| auction | 3000 | elastic, tuned | ok | bid 7.2 / 220 / 385, 82; view 3.7 / 5.0 / 7.1, 4.0 | – | 0.0% | 0.25 | – |
| auction | 3000 | elastic, fast elastic | ok | bid 5.9 / 230 / 384, 80; view 2.6 / 2.8 / 3.0, 2.6 | – | 0.0% | 0.24 | – |
| auction | 3000 | mover | **33.1% answered** | bid 1005 / 1214 / 2299, 1094; view 1004 / 1226 / 2206, 1092 | – | 0.0% | 0.16 | 21.0s asia 224ms |
| auction | 3000 | replicas | ok | bid 104 / 201 / 218, 103; view 3.6 / 4.6 / 6.2, 3.8 | – | 0.0% | 0.19 | – |
| auction | 3000 | both | ok | bid 6.4 / 211 / 397, 86; view 3.6 / 4.6 / 6.2, 3.8 | – | 0.0% | 0.19 | 20.1s asia 202ms |
| auction | 3000 | fast mover | ok | bid 5.3 / 210 / 388, 86; view 2.8 / 217 / 381, 83 | – | 0.0% | 0.19 | 20.2s asia 199ms |
| auction | 3000 | fast replicas | ok | bid 103 / 200 / 217, 102; view 2.6 / 2.8 / 3.0, 2.6 | – | 0.0% | 0.18 | – |
| auction | 3000 | fast both | ok | bid 5.0 / 211 / 383, 84; view 2.6 / 2.8 / 3.0, 2.6 | – | 0.0% | 0.19 | 20.1s asia 178ms |
| leaderboard | 10 | elastic, tuned | ok | submit 5.5 / 5.8 / 6.0, 5.2; top 4.5 / 4.8 / 45, 6.0 | – | 0.0% | 1.84 | – |
| leaderboard | 10 | elastic, shipped | ok | submit 5.6 / 111 / 206, 38; top 4.6 / 112 / 205, 41 | – | 0.0% | 1.63 | – |
| leaderboard | 10 | mover | ok | submit 5.7 / 216 / 297, 69; top 3.7 / 218 / 295, 64 | – | 0.0% | 0.61 | 70.3s asia 206ms |
| leaderboard | 10 | replicas | ok | submit 105 / 200 / 219, 102; top 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 0.96 | – |
| leaderboard | 10 | both | ok | submit 5.7 / 222 / 305, 72; top 3.5 / 3.8 / 3.9, 3.5 | – | 0.0% | 0.97 | 70.9s asia 206ms |
| leaderboard | 300 | elastic, tuned | ok | submit 5.0 / ? / 8.0, ?; top 4.6 / ? / 7.5, ? | – | 0.0% | 0.50 | – |
| leaderboard | 300 | mover | ok | submit 5.6 / 219 / 307, 70; top 3.9 / 220 / 303, 70 | – | 0.0% | 0.39 | 35.0s asia 207ms |
| leaderboard | 300 | replicas | ok | submit 105 / 201 / 219, 103; top 3.5 / 3.8 / 4.5, 3.5 | – | 0.0% | 0.42 | – |
| leaderboard | 300 | both | ok | submit 5.6 / 217 / 304, 70; top 3.5 / 3.8 / 4.5, 3.5 | – | 0.0% | 0.42 | 35.0s asia 182ms |
| leaderboard | 3000 | elastic, tuned | ok | submit 4.3 / ? / 12.8, ?; top 4.8 / ? / 13.5, ? | – | 0.0% | 0.34 | – |
| leaderboard | 3000 | mover | **33.1% answered** | submit 1005 / 1219 / 2193, 1090; top 1004 / 1221 / 2195, 1090 | – | 0.0% | 0.22 | 21.2s asia 200ms |
| leaderboard | 3000 | replicas | **83.3% answered** | submit 1107 / 1201 / 1218, 1107; top 3.5 / 4.0 / 5.0, 3.6 | – | 0.0% | 0.25 | – |
| leaderboard | 3000 | both | **83.0% answered** | submit 1005 / 1237 / 2277, 1100; top 3.5 / 4.0 / 5.0, 3.6 | – | 0.0% | 0.25 | 21.4s asia 192ms |
| leaderboard | 3000 | fast both | ok | submit 4.8 / 215 / 382, 83; top 2.6 / 2.8 / 3.0, 2.6 | – | 0.0% | 0.25 | 20.5s asia 219ms |
| rate limit | 10 | elastic, tuned | ok | take 25 / 336 / 706, 121 | 89.0% | – | 3.51 | – |
| rate limit | 10 | elastic, shipped | ok | take 8.4 / 220 / 347, 71 | 93.0% | – | 3.81 | – |
| rate limit | 10 | mover | ok | take 3.7 / 220 / 294, 63 | 99.9% | – | 0.16 | 63.9s asia 201ms |
| rate limit | 300 | elastic, tuned | ok | take 7.1 / 400 / 726, 118 | 97.8% | – | 0.87 | – |
| rate limit | 300 | elastic, shipped | ok | take 6.3 / 270 / 688, 80 | 97.7% | – | 0.98 | – |
| rate limit | 300 | mover | ok | take 3.9 / 216 / 304, 69 | 100.0% | – | 0.15 | 34.9s asia 198ms |
| rate limit | 3000 | elastic, tuned | ok | take 8.1 / 443 / 846, 133 | 97.7% | – | 0.64 | – |
| rate limit | 3000 | elastic, shipped | ok | take 7.4 / ? / 945, ? | 97.5% | – | 0.69 | – |
| rate limit | 3000 | elastic, fast elastic | ok | take 6.4 / 471 / 770, 132 | 98.2% | – | 0.42 | – |
| rate limit | 3000 | mover | **33.1% answered** | take 1004 / 1223 / 2204, 1091 | 42.8% | – | 0.15 | 21.2s asia 172ms |
| rate limit | 3000 | fast mover | ok | take 2.8 / 215 / 381, 83 | 100.0% | – | 0.15 | 20.4s asia 200ms |
| ad pacing | 10 | elastic, tuned | ok | spend 127 / 532 / 999, 204; status 3.5 / 3.8 / 4.6, 6.0 | 100.0% | – | 3.88 | – |
| ad pacing | 10 | elastic, shipped | ok | spend 114 / 606 / 1217, 231; status 3.5 / 179 / 209, 32 | 100.0% | – | 5.29 | – |
| ad pacing | 10 | mover | ok | spend 5.6 / 213 / 296, 64; status 3.6 / 205 / 294, 58 | 100.0% | – | 0.84 | 66.1s asia 220ms |
| ad pacing | 10 | replicas | ok | spend 104 / 201 / 217, 100; status 3.5 / 3.7 / 3.9, 3.5 | 100.0% | – | 1.25 | – |
| ad pacing | 10 | both | ok | spend 5.6 / 216 / 298, 64; status 3.5 / 3.8 / 3.9, 3.5 | 100.0% | – | 1.26 | 66.1s asia 177ms |
| ad pacing | 300 | elastic, tuned | ok | spend 91 / 613 / 933, 209; status 3.5 / 4.4 / 6.2, 3.7 | 99.8% | – | 0.81 | – |
| ad pacing | 300 | elastic, shipped | ok | spend 151 / ? / 1119, ?; status 3.6 / ? / 6.2, ? | 100.0% | – | 0.88 | – |
| ad pacing | 300 | mover | ok | spend 6.6 / 218 / 306, 71; status 3.9 / 224 / 308, 69 | 100.0% | – | 0.77 | 34.8s asia 202ms |
| ad pacing | 300 | replicas | ok | spend 106 / 203 / 220, 105; status 3.5 / 3.8 / 4.0, 3.5 | 100.0% | – | 0.80 | – |
| ad pacing | 300 | both | ok | spend 6.6 / 219 / 304, 71; status 3.5 / 3.8 / 4.0, 3.5 | 100.0% | – | 0.80 | 34.9s asia 201ms |
| ad pacing | 3000 | elastic, tuned | **97.8% answered** | spend 557 / 1604 / 2510, 728; status 4.7 / 254 / 471, 76 | 100.0% | – | 0.50 | – |
| ad pacing | 3000 | elastic, shipped | **95.4% answered** | spend 703 / ? / 3624, ?; status 5.2 / ? / 514, ? | 100.0% | – | 0.49 | – |
| ad pacing | 3000 | elastic, fast elastic | ok | spend 59 / 566 / 925, 188; status 2.7 / 5.2 / 6.3, 3.2 | 100.0% | – | 0.38 | – |
| ad pacing | 3000 | mover | **33.2% answered** | spend 1007 / 1226 / 2262, 1094; status 1004 / 1219 / 2167, 1090 | 48.9% | – | 0.32 | 21.1s asia 174ms |
| ad pacing | 3000 | replicas | **38.6% answered** | spend 1111 / 1203 / 1221, 1111; status 3.5 / 3.8 / 4.0, 3.5 | 52.0% | – | 0.34 | – |
| ad pacing | 3000 | both | **38.2% answered** | spend 1007 / 1230 / 2270, 1095; status 3.5 / 3.8 / 4.0, 3.5 | 51.4% | – | 0.34 | 21.3s asia 208ms |
| ad pacing | 3000 | fast both | ok | spend 6.3 / 218 / 382, 85; status 2.5 / 2.8 / 3.0, 2.5 | 100.0% | – | 0.27 | 20.5s asia 168ms |
| game economy | 10 | elastic, tuned | ok | item 3.5 / 3.8 / 178, 6.3; mint 5.6 / 247 / 544, 57; trade 103 / 293 / 537, 128 | 100.0% | – | 2.71 | – |
| game economy | 10 | elastic, shipped | ok | item 3.6 / 164 / 259, 38; mint 5.8 / 253 / 455, 77; trade 93 / 251 / 492, 96 | 100.0% | – | 2.37 | – |
| game economy | 10 | mover | ok | item 3.6 / 212 / 291, 63; mint 5.6 / 221 / 298, 69; trade 5.7 / 250 / 300, 67 | 100.0% | – | 0.64 | 68.3s asia 184ms |
| game economy | 10 | replicas | ok | item 3.5 / 3.8 / 3.9, 3.5; mint 107 / 200 / 220, 104; trade 106 / 198 / 219, 102 | 100.0% | – | 1.02 | – |
| game economy | 10 | both | ok | item 3.5 / 3.8 / 3.9, 3.5; mint 5.6 / 231 / 308, 68; trade 5.7 / 243 / 287, 68 | 100.0% | – | 1.02 | 68.0s asia 199ms |
| game economy | 300 | elastic, tuned | ok | item 3.5 / 4.2 / 5.5, 3.7; mint 5.5 / 9.3 / 290, 22; trade 7.2 / 272 / 526, 102 | 100.0% | – | 0.90 | – |
| game economy | 300 | elastic, shipped | ok | item 3.5 / 4.1 / 5.6, 3.7; mint 5.5 / 21 / 521, 29; trade 5.8 / 266 / 535, 90 | 100.0% | – | 0.84 | – |
| game economy | 300 | mover | ok | item 3.9 / 220 / 304, 69; mint 6.0 / 218 / 308, 71; trade 6.3 / 222 / 304, 72 | 100.0% | – | 0.62 | 35.4s asia 172ms |
| game economy | 300 | replicas | ok | item 3.5 / 3.8 / 4.4, 3.5; mint 105 / 202 / 219, 103; trade 106 / 203 / 220, 105 | 100.0% | – | 0.65 | – |
| game economy | 300 | both | ok | item 3.5 / 3.8 / 4.4, 3.5; mint 5.8 / 217 / 308, 70; trade 6.0 / 222 / 306, 72 | 100.0% | – | 0.65 | 35.1s asia 195ms |
| game economy | 3000 | elastic, tuned | ok | item 3.8 / 5.9 / 8.1, 4.3; mint 5.8 / 22 / 520, 30; trade 43 / 274 / 474, 121 | 100.0% | – | 0.58 | – |
| game economy | 3000 | elastic, shipped | ok | item 3.8 / 5.6 / 7.8, 4.2; mint 5.7 / 9.7 / 235, 16.1; trade 8.1 / 258 / 371, 81 | 100.0% | – | 0.58 | – |
| game economy | 3000 | elastic, fast elastic | ok | item 2.8 / 5.2 / 6.2, 3.4; mint 4.9 / 7.2 / 280, 21; trade 6.3 / 268 / 441, 103 | 100.0% | – | 0.50 | – |
| game economy | 3000 | elastic, fast shipped | ok | item 2.8 / 5.2 / 6.2, 3.4; mint 4.9 / 6.8 / 263, 17.2; trade 6.0 / 245 / 368, 77 | 100.0% | – | 0.49 | – |
| game economy | 3000 | mover | **33.3% answered** | item 1004 / 1222 / 2280, 1093; mint 1006 / 1223 / 2235, 1093; trade 1006 / 1232 / 2253, 1093 | 49.1% | – | 0.30 | 21.2s asia 215ms |
| game economy | 3000 | replicas | **73.7% answered** | item 3.5 / 3.9 / 4.8, 3.6; mint 1110 / 1203 / 1220, 1110; trade 1111 / 1203 / 1220, 1111 | 82.4% | – | 0.34 | – |
| game economy | 3000 | both | **73.3% answered** | item 3.5 / 3.9 / 4.8, 3.6; mint 1006 / 1236 / 2276, 1101; trade 1006 / 1231 / 2305, 1101 | 81.7% | – | 0.34 | 21.2s asia 189ms |
| game economy | 3000 | fast both | ok | item 2.5 / 2.8 / 3.0, 2.6; mint 6.2 / 218 / 385, 85; trade 6.3 / 218 / 381, 85 | 100.0% | – | 0.31 | 20.4s asia 189ms |
| game economy | 3000 | parts | ok | item 3.5 / 3.9 / 4.8, 3.6; mint 7.5 / 221 / 419, 88; trade 7.8 / 221 / 402, 88 | 100.0% | – | 0.57 | 20.4s asia 185ms, 20.2s asia 192ms, 20.3s asia 215ms, 20.2s asia 200ms |
| presence | 10 | elastic, tuned | ok | beat 5.5 / 5.8 / 6.0, 5.9; leave 5.5 / 5.8 / 5.9, 5.5; online 3.5 / 3.8 / 5.3, 3.5 | – | – | 2.65 | – |
| presence | 10 | elastic, shipped | ok | beat 5.6 / 112 / 209, 37; leave 5.7 / 186 / 191, 70; online 3.6 / 109 / 198, 32 | – | – | 2.49 | – |
| presence | 10 | mover | ok | beat 3.6 / 223 / 299, 65; leave 3.8 / 245 / 263, 88; online 3.7 / 243 / 303, 73 | – | – | 0.16 | 64.9s asia 182ms |
| presence | 10 | replicas | ok | beat 102 / 201 / 217, 98; leave 101 / 203 / 213, 100; online 3.5 / 3.8 / 3.9, 3.5 | – | – | 0.64 | – |
| presence | 10 | both | ok | beat 3.7 / 216 / 300, 64; leave 3.8 / 260 / 273, 89; online 3.5 / 3.8 / 4.0, 3.5 | – | – | 0.65 | 65.4s asia 194ms |
| presence | 300 | elastic, tuned | ok | beat 5.6 / 7.0 / 8.1, 5.8; leave 5.6 / 7.1 / 7.9, 5.9; online 4.5 / 5.3 / 6.9, 4.7 | – | – | 1.15 | – |
| presence | 300 | mover | ok | beat 3.9 / 218 / 303, 70; leave 4.0 / 211 / 291, 70; online 3.9 / 218 / 300, 71 | – | – | 0.15 | 35.5s asia 209ms |
| presence | 300 | replicas | ok | beat 104 / 201 / 218, 102; leave 105 / 201 / 217, 104; online 3.5 / 3.8 / 4.0, 3.5 | – | – | 0.19 | – |
| presence | 300 | both | ok | beat 3.9 / 217 / 304, 70; leave 4.0 / 213 / 296, 71; online 3.5 / 3.8 / 4.0, 3.5 | – | – | 0.19 | 35.6s asia 204ms |
| presence | 3000 | elastic, tuned | ok | beat 25 / ? / 879, ?; leave 24 / ? / 887, ?; online 46 / ? / 910, ? | – | – | 0.87 | – |
| presence | 3000 | mover | **33.1% answered** | beat 1004 / 1222 / 2252, 1093; leave 1004 / 1229 / 2032, 1085; online 1004 / 1225 / 2200, 1096 | – | – | 0.15 | 21.3s asia 220ms |
| presence | 3000 | replicas | **43.4% answered** | beat 1108 / 1201 / 1218, 1108; leave 1110 / 1203 / 1218, 1112; online 3.5 / 3.8 / 4.3, 3.5 | – | – | 0.16 | – |
| presence | 3000 | both | **43.1% answered** | beat 1004 / 1224 / 2247, 1093; leave 1004 / 1212 / 2224, 1083; online 3.5 / 3.8 / 4.3, 3.5 | – | – | 0.17 | 21.3s asia 204ms |
| presence | 3000 | fast both | ok | beat 2.8 / 215 / 377, 83; leave 2.8 / 217 / 352, 84; online 2.6 / 2.8 / 3.0, 2.6 | – | – | 0.16 | 20.5s asia 185ms |
| promo code | 10 | elastic, tuned | ok | claim 97 / 287 / 556, 119; left 3.5 / 3.9 / 221, 14.2 | 100.0% | – | 2.52 | – |
| promo code | 10 | elastic, shipped | ok | claim 102 / 289 / 569, 134; left 3.6 / 204 / 301, 57 | 100.0% | – | 2.12 | – |
| promo code | 10 | mover | ok | claim 5.5 / 214 / 300, 69; left 3.7 / 234 / 301, 71 | 100.0% | – | 0.59 | 63.9s asia 190ms |
| promo code | 10 | replicas | ok | claim 104 / 201 / 219, 99; left 3.5 / 3.8 / 3.9, 3.5 | 100.0% | – | 0.93 | – |
| promo code | 10 | both | ok | claim 5.6 / 216 / 303, 69; left 3.5 / 3.8 / 3.9, 3.5 | 100.0% | – | 0.94 | 64.8s asia 202ms |
| promo code | 300 | elastic, tuned | ok | claim 6.5 / 238 / 313, 71; left 3.5 / 3.8 / 4.3, 3.6 | 100.0% | – | 0.87 | – |
| promo code | 300 | mover | ok | claim 5.9 / 221 / 305, 70; left 3.9 / 219 / 303, 70 | 100.0% | – | 0.56 | 35.3s asia 191ms |
| promo code | 300 | replicas | ok | claim 105 / 201 / 219, 103; left 3.5 / 3.8 / 4.4, 3.5 | 100.0% | – | 0.58 | – |
| promo code | 300 | both | ok | claim 5.8 / 221 / 306, 71; left 3.5 / 3.8 / 4.3, 3.5 | 100.0% | – | 0.58 | 35.3s asia 191ms |
| promo code | 3000 | elastic, tuned | **63.0% answered** | claim 1007 / 1238 / 1775, 1096; left 101 / 254 / 256, 125 | 76.6% | – | 0.34 | – |
| promo code | 3000 | elastic, fast elastic | ok | claim 6.3 / 235 / 393, 84; left 2.5 / 2.8 / 3.0, 2.5 | 100.0% | – | 0.32 | – |
| promo code | 3000 | mover | **33.0% answered** | claim 1006 / 1224 / 2212, 1093; left 1004 / 1225 / 2265, 1092 | 54.9% | – | 0.31 | 21.3s asia 188ms |
| promo code | 3000 | replicas | **63.4% answered** | claim 1111 / 1203 / 1220, 1110; left 3.5 / 3.9 / 4.6, 3.6 | 77.9% | – | 0.34 | – |
| promo code | 3000 | both | **63.0% answered** | claim 1006 / 1228 / 2281, 1100; left 3.5 / 3.9 / 4.6, 3.6 | 77.1% | – | 0.34 | 21.3s asia 199ms |
| promo code | 3000 | fast both | ok | claim 6.1 / 216 / 379, 84; left 2.5 / 2.8 / 3.0, 2.6 | 100.0% | – | 0.27 | 20.4s asia 205ms |
| promo code | 3000 | parts | ok | claim 7.1 / 219 / 391, 85; left 3.5 / 3.9 / 4.5, 3.6 | 100.0% | – | 0.54 | 20.5s asia 170ms, 20.2s asia 173ms, 20.1s asia 218ms, 20.2s asia 197ms, 19.9s asia 212ms |
| credits wallet | 10 | elastic, tuned | ok | balance 3.5 / 3.7 / 4.0, 4.2; debit 5.6 / 51 / 584, 31 | 100.0% | – | 3.25 | – |
| credits wallet | 10 | elastic, shipped | ok | balance 3.6 / 195 / 280, 63; debit 5.7 / 223 / 470, 77 | 100.0% | – | 3.66 | – |
| credits wallet | 10 | mover | ok | balance 3.6 / 211 / 287, 61; debit 5.6 / 220 / 298, 67 | 100.0% | – | 1.01 | 71.2s asia 197ms |
| credits wallet | 10 | replicas | ok | balance 3.5 / 3.7 / 3.9, 3.5; debit 104 / 202 / 218, 101 | 100.0% | – | 1.49 | – |
| credits wallet | 10 | both | ok | balance 3.5 / 3.8 / 3.9, 3.5; debit 5.6 / 214 / 297, 67 | 100.0% | – | 1.49 | 72.1s asia 189ms |
| credits wallet | 300 | elastic, tuned | ok | balance 3.6 / 4.9 / 6.7, 3.8; debit 5.6 / 7.6 / 579, 27 | 100.0% | – | 1.09 | – |
| credits wallet | 300 | elastic, shipped | ok | balance 3.6 / ? / 6.8, ?; debit 5.6 / ? / 690, ? | 100.0% | – | 1.17 | – |
| credits wallet | 300 | mover | ok | balance 3.9 / 217 / 303, 70; debit 6.9 / 219 / 304, 72 | 100.0% | – | 0.91 | 35.2s asia 159ms |
| credits wallet | 300 | replicas | ok | balance 3.5 / 3.8 / 4.0, 3.5; debit 106 / 203 / 220, 104 | 100.0% | – | 0.93 | – |
| credits wallet | 300 | both | ok | balance 3.5 / 3.8 / 4.0, 3.5; debit 6.8 / 219 / 305, 72 | 100.0% | – | 0.93 | 35.2s asia 207ms |
| credits wallet | 3000 | elastic, tuned | **98.6% answered** | balance 4.4 / 92 / 265, 31; debit 6.6 / 952 / 1882, 205 | 100.0% | – | 0.83 | – |
| credits wallet | 3000 | elastic, shipped | **97.9% answered** | balance 4.5 / ? / 306, ?; debit 6.7 / ? / 2306, ? | 100.0% | – | 0.84 | – |
| credits wallet | 3000 | elastic, fast elastic | ok | balance 4.5 / 5.9 / 6.4, 4.3; debit 5.6 / 208 / 735, 50 | 100.0% | – | 0.52 | – |
| credits wallet | 3000 | mover | **33.0% answered** | balance 1004 / 1220 / 2144, 1089; debit 1007 / 1225 / 2213, 1093 | 38.0% | – | 0.32 | 21.3s asia 188ms |
| credits wallet | 3000 | replicas | **43.3% answered** | balance 3.5 / 3.8 / 4.2, 3.5; debit 1111 / 1203 / 1220, 1110 | 42.6% | – | 0.34 | – |
| credits wallet | 3000 | both | **43.0% answered** | balance 3.5 / 3.8 / 4.3, 3.5; debit 1007 / 1228 / 2238, 1094 | 42.2% | – | 0.34 | 21.6s asia 171ms |
| credits wallet | 3000 | fast mover | ok | balance 2.8 / 215 / 380, 83; debit 6.4 / 218 / 381, 86 | 100.0% | – | 0.30 | 20.5s asia 195ms |
| credits wallet | 3000 | fast both | ok | balance 2.5 / 2.8 / 3.0, 2.6; debit 6.4 / 218 / 383, 86 | 100.0% | – | 0.31 | 20.5s asia 216ms |
