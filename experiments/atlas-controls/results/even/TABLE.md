# Results: demand even

Written by `npm run table`. Simulated latency in ms, modelled dollars. Medians of the seeds. Verdicts are for the elastic object, by the atlas's rule.

| workload | load | atlas | with "both" as one more rival | mover | replicas | both | fast mover | fast replicas | fast both | parts |
|---|---|---|---|---|---|---|---|---|---|---|
| auction | 300/s | lose | **lose** | tie | lose | lose | – | – | – | – |
| auction | 3000/s | tie | **tie** | – | – | – | – | – | – | – |
| game economy | 300/s | tie | **tie** | tie | tie | tie | – | – | – | – |
| game economy | 3000/s | tie | **tie** | – | – | win | – | – | tie | win |
| promo code | 300/s | tie | **tie** | win | tie | tie | – | – | – | – |
| promo code | 3000/s | lose | **lose** | – | – | – | – | – | – | – |

## Why

- auction 300/s against mover: **tie**. Better: view p50 3.5 against 101 ms, view p99 4.5 against 217 ms. Worse: bid p99 455 against 217 ms.
- auction 300/s against replicas: **lose**. Worse: bid p99 455 against 216 ms.
- auction 300/s against both: **lose**. Worse: bid p99 455 against 216 ms.
- game economy 300/s against mover: **tie**. Better: item p50 3.5 against 101 ms, item p99 5.2 against 217 ms, mint p50 5.5 against 103 ms. Worse: trade p99 377 against 219 ms.
- game economy 300/s against replicas: **tie**. Better: mint p50 5.5 against 103 ms. Worse: trade p99 377 against 219 ms.
- game economy 300/s against both: **tie**. Better: mint p50 5.5 against 103 ms. Worse: trade p99 377 against 219 ms.
- game economy 3000/s against both: **win**. Better: the other fails: 73.6% answered.
- game economy 3000/s against fast both: **tie**. Better: mint p50 4.9 against 102 ms. Worse: trade p99 433 against 218 ms.
- game economy 3000/s against parts: **win**. Better: mint p50 5.7 against 103 ms.
- promo code 300/s against mover: **win**. Better: left p50 3.5 against 101 ms, left p99 4.2 against 217 ms.
- promo code 300/s against replicas: **tie**.
- promo code 300/s against both: **tie**.

## Numbers

Latency by method: p50 / p90 / p99, mean. For the elastic object p90 and mean are from seed 1 in most rows; ? where I did not repeat the run.

| workload | load | system | rule and answers | latency | served | stale reads | $ per million | moves (seed 1) |
|---|---|---|---|---|---|---|---|---|
| auction | 300 | elastic, tuned | ok | bid 106 / 280 / 455, 137; view 3.5 / 3.9 / 4.5, 3.6 | – | 0.0% | 0.36 | – |
| auction | 300 | mover | ok | bid 102 / 197 / 217, 99; view 101 / 197 / 217, 98 | – | 0.0% | 0.19 | – |
| auction | 300 | replicas | ok | bid 102 / 197 / 216, 99; view 3.5 / 3.9 / 4.6, 3.6 | – | 0.0% | 0.21 | – |
| auction | 300 | both | ok | bid 102 / 197 / 216, 99; view 3.5 / 3.9 / 4.6, 3.6 | – | 0.0% | 0.21 | – |
| auction | 3000 | elastic, tuned | ok | bid 104 / ? / 220, ?; view 3.7 / ? / 6.5, ? | – | 0.0% | 0.24 | – |
| game economy | 300 | elastic, tuned | ok | item 3.5 / 3.9 / 5.2, 3.6; mint 5.5 / 46 / 307, 17.2; trade 106 / 243 / 377, 114 | 100.0% | – | 0.91 | – |
| game economy | 300 | elastic, shipped | ok | item 3.5 / ? / 5.3, ?; mint 5.5 / ? / 195, ?; trade 109 / ? / 486, ? | 100.0% | – | 0.93 | – |
| game economy | 300 | mover | ok | item 101 / 197 / 217, 98; mint 103 / 199 / 219, 100; trade 103 / 199 / 219, 99 | 100.0% | – | 0.62 | – |
| game economy | 300 | replicas | ok | item 3.5 / 3.8 / 4.3, 3.5; mint 103 / 199 / 219, 100; trade 103 / 199 / 219, 99 | 100.0% | – | 0.65 | – |
| game economy | 300 | both | ok | item 3.5 / 3.8 / 4.3, 3.5; mint 103 / 199 / 219, 100; trade 103 / 199 / 219, 99 | 100.0% | – | 0.65 | – |
| game economy | 3000 | elastic, tuned | ok | item 3.7 / ? / 7.2, ?; mint 5.8 / ? / 530, ?; trade 106 / ? / 365, ? | 100.0% | – | 0.58 | – |
| game economy | 3000 | elastic, shipped | ok | item 3.7 / 5.4 / 7.1, 4.1; mint 5.7 / 57 / 204, 20; trade 105 / 213 / 314, 115 | 100.0% | – | 0.56 | – |
| game economy | 3000 | elastic, fast elastic | ok | item 2.8 / 4.8 / 6.1, 3.2; mint 4.9 / 61 / 265, 21; trade 107 / 266 / 433, 126 | 100.0% | – | 0.54 | – |
| game economy | 3000 | elastic, fast shipped | ok | item 2.7 / 4.8 / 6.1, 3.2; mint 5.0 / 91 / 394, 28; trade 160 / 275 / 490, 140 | 100.0% | – | 0.53 | – |
| game economy | 3000 | both | **73.6% answered** | item 3.5 / 3.9 / 4.6, 3.6; mint 1103 / 1199 / 1219, 1099; trade 1103 / 1199 / 1218, 1099 | 82.4% | – | 0.34 | – |
| game economy | 3000 | fast both | ok | item 2.5 / 2.8 / 3.0, 2.6; mint 102 / 198 / 218, 98; trade 103 / 199 / 218, 100 | 100.0% | – | 0.31 | – |
| game economy | 3000 | parts | ok | item 3.5 / 3.9 / 4.6, 3.6; mint 103 / 215 / 295, 107; trade 104 / 214 / 292, 106 | 100.0% | – | 0.56 | 0.3s eu 94ms |
| promo code | 300 | elastic, tuned | ok | claim 103 / 200 / 221, 100; left 3.5 / 3.8 / 4.2, 3.5 | 100.0% | – | 0.85 | – |
| promo code | 300 | mover | ok | claim 102 / 198 / 219, 99; left 101 / 198 / 217, 99 | 100.0% | – | 0.56 | – |
| promo code | 300 | replicas | ok | claim 102 / 199 / 219, 99; left 3.5 / 3.8 / 4.2, 3.5 | 100.0% | – | 0.58 | – |
| promo code | 300 | both | ok | claim 102 / 199 / 219, 99; left 3.5 / 3.8 / 4.2, 3.5 | 100.0% | – | 0.58 | – |
| promo code | 3000 | elastic, tuned | **63.3% answered** | claim 1103 / ? / 1219, ?; left 86 / ? / 255, ? | 77.1% | – | 0.33 | – |
