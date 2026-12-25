# Results: demand stays

Written by `npm run table`. Simulated latency in ms, modelled dollars. Medians of the seeds. Verdicts are for the elastic object, by the atlas's rule.

| workload | load | atlas | with "both" as one more rival | mover | replicas | both | fast mover | fast replicas | fast both | parts |
|---|---|---|---|---|---|---|---|---|---|---|
| auction | 300/s | tie | **tie** | win | tie | tie | – | – | – | – |
| auction | 3000/s | tie | **tie** | – | – | – | – | – | – | – |
| game economy | 300/s | win | **tie** | win | tie | tie | – | – | – | – |
| game economy | 3000/s | win | **win** | – | – | win | – | – | tie | tie |
| promo code | 300/s | tie | **tie** | win | tie | tie | – | – | – | – |
| promo code | 3000/s | lose | **lose** | – | – | – | – | – | – | – |

## Why

- auction 300/s against mover: **win**. Better: view p99 4.8 against 209 ms.
- auction 300/s against replicas: **tie**.
- auction 300/s against both: **tie**.
- game economy 300/s against mover: **win**. Better: item p99 5.7 against 209 ms.
- game economy 300/s against replicas: **tie**.
- game economy 300/s against both: **tie**.
- game economy 3000/s against both: **win**. Better: the other fails: 73.6% answered.
- game economy 3000/s against fast both: **tie**.
- game economy 3000/s against parts: **tie**.
- promo code 300/s against mover: **win**. Better: left p99 4.3 against 211 ms.
- promo code 300/s against replicas: **tie**.
- promo code 300/s against both: **tie**.

## Numbers

Latency by method: p50 / p90 / p99, mean. For the elastic object p90 and mean are from seed 1 in most rows; ? where I did not repeat the run.

| workload | load | system | rule and answers | latency | served | stale reads | $ per million | moves (seed 1) |
|---|---|---|---|---|---|---|---|---|
| auction | 300 | elastic, tuned | ok | bid 5.7 / 159 / 211, 43; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.28 | – |
| auction | 300 | mover | ok | bid 5.7 / 116 / 208, 42; view 3.8 / 118 / 209, 41 | – | 0.0% | 0.21 | – |
| auction | 300 | replicas | ok | bid 5.6 / 115 / 208, 42; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.23 | – |
| auction | 300 | both | ok | bid 5.6 / 115 / 208, 42; view 3.5 / 3.9 / 4.8, 3.6 | – | 0.0% | 0.23 | – |
| auction | 3000 | elastic, tuned | ok | bid 6.6 / ? / 212, ?; view 3.7 / ? / 6.7, ? | – | 0.0% | 0.24 | – |
| game economy | 300 | elastic, tuned | ok | item 3.5 / 4.1 / 5.6, 3.6; mint 5.5 / 8.3 / 178, 12.0; trade 90 / 211 / 450, 88 | 100.0% | – | 0.92 | – |
| game economy | 300 | elastic, shipped | ok | item 3.6 / ? / 5.7, ?; mint 5.5 / ? / 171, ?; trade 5.7 / ? / 221, ? | 100.0% | – | 0.79 | – |
| game economy | 300 | mover | ok | item 3.8 / 157 / 209, 41; mint 5.8 / 121 / 212, 43; trade 6.0 / 119 / 209, 43 | 100.0% | – | 0.62 | – |
| game economy | 300 | replicas | ok | item 3.5 / 3.8 / 4.4, 3.5; mint 5.7 / 121 / 211, 43; trade 5.8 / 119 / 210, 43 | 100.0% | – | 0.65 | – |
| game economy | 300 | both | ok | item 3.5 / 3.8 / 4.4, 3.5; mint 5.7 / 121 / 211, 43; trade 5.8 / 119 / 210, 43 | 100.0% | – | 0.65 | – |
| game economy | 3000 | elastic, tuned | ok | item 3.9 / ? / 8.0, ?; mint 5.8 / ? / 181, ?; trade 9.4 / ? / 484, ? | 100.0% | – | 0.57 | – |
| game economy | 3000 | elastic, shipped | ok | item 3.7 / 5.5 / 7.4, 4.1; mint 5.6 / 8.4 / 167, 11.3; trade 7.6 / 122 / 213, 44 | 100.0% | – | 0.56 | – |
| game economy | 3000 | elastic, fast elastic | ok | item 2.9 / 5.3 / 6.3, 3.5; mint 4.8 / 6.6 / 157, 11.4; trade 87 / 203 / 406, 83 | 100.0% | – | 0.49 | – |
| game economy | 3000 | elastic, fast shipped | ok | item 2.9 / 5.3 / 6.3, 3.5; mint 4.8 / 6.5 / 160, 10.3; trade 5.8 / 120 / 210, 43 | 100.0% | – | 0.47 | – |
| game economy | 3000 | both | **73.6% answered** | item 3.5 / 4.0 / 4.9, 3.6; mint 1006 / 1121 / 1211, 1043; trade 1006 / 1154 / 1210, 1044 | 82.2% | – | 0.34 | – |
| game economy | 3000 | fast both | ok | item 2.6 / 2.8 / 3.0, 2.6; mint 5.7 / 120 / 210, 42; trade 5.9 / 154 / 211, 44 | 100.0% | – | 0.31 | – |
| game economy | 3000 | parts | ok | item 3.5 / 4.0 / 4.9, 3.6; mint 6.7 / 153 / 213, 44; trade 7.0 / 154 / 212, 45 | 100.0% | – | 0.56 | – |
| promo code | 300 | elastic, tuned | ok | claim 6.2 / 121 / 213, 44; left 3.5 / 3.8 / 4.3, 3.6 | 100.0% | – | 0.85 | – |
| promo code | 300 | mover | ok | claim 5.7 / 120 / 211, 42; left 3.8 / 154 / 211, 42 | 100.0% | – | 0.56 | – |
| promo code | 300 | replicas | ok | claim 5.7 / 120 / 210, 42; left 3.5 / 3.8 / 4.3, 3.5 | 100.0% | – | 0.58 | – |
| promo code | 300 | both | ok | claim 5.7 / 120 / 210, 42; left 3.5 / 3.8 / 4.3, 3.5 | 100.0% | – | 0.58 | – |
| promo code | 3000 | elastic, tuned | **63.3% answered** | claim 1006 / ? / 1211, ?; left 9.2 / ? / 255, ? | 77.2% | – | 0.33 | – |
