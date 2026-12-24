 1:59  up 1 day, 11:25, 2 users, load averages: 28.89 31.70 26.28
# latency (open loop) m=150000 cost_ns=2000 N=8 hot=0.5; offered load as multiple of 1-thread capacity (500000 ops/s)
| mix | offered x | system | p50 us | p99 us | p99.9 us | correctness |
|---|---|---|---|---|---|---|
| 90/9/1 | 0.4 | baseline | 206106.2 | 234334.4 | 235398.1 | OK mism=0 |
| 90/9/1 | 0.4 | elastic | 6024.0 | 90284.9 | 111269.9 | OK mism=0 reads=134991 stale_ops(mean=6024,max=20479) |
| 90/9/1 | 0.4 | key-split | 23229.3 | 324884.8 | 364919.0 | OK mism=0 |
| 90/9/1 | 1.5 | baseline | 959908.3 | 2308260.0 | 2337443.7 | OK mism=0 |
| 90/9/1 | 1.5 | elastic | 22472.8 | 284294.4 | 290356.4 | OK mism=0 reads=134991 stale_ops(mean=20990,max=68086) |
| 90/9/1 | 1.5 | key-split | 52275.1 | 632476.7 | 647382.9 | OK mism=0 |
| 90/9/1 | 4 | baseline | 1236784.5 | 2485598.3 | 2508216.6 | OK mism=0 |
| 90/9/1 | 4 | elastic | 48052.6 | 174583.0 | 203429.4 | OK mism=0 reads=134991 stale_ops(mean=29872,max=80036) |
| 90/9/1 | 4 | key-split | 51239.3 | 1001736.9 | 1005694.9 | OK mism=0 |
| 50/40/10 | 0.4 | baseline | 1081322.1 | 1641074.2 | 1641877.9 | OK mism=0 |
| 50/40/10 | 0.4 | elastic | 11162.3 | 140535.7 | 176362.1 | OK mism=0 reads=75068 stale_ops(mean=14119,max=35743) |
| 50/40/10 | 0.4 | key-split | 25715.4 | 604036.5 | 610614.1 | OK mism=0 |
| 50/40/10 | 1.5 | baseline | 1404344.4 | 2441769.5 | 2477789.8 | OK mism=0 |
| 50/40/10 | 1.5 | elastic | 4240.1 | 204471.5 | 209131.1 | OK mism=0 reads=75068 stale_ops(mean=42238,max=81504) |
| 50/40/10 | 1.5 | key-split | 39635.0 | 632350.9 | 634028.5 | OK mism=0 |
| 50/40/10 | 4 | baseline | 761094.9 | 1585689.7 | 1589420.0 | OK mism=0 |
| 50/40/10 | 4 | elastic | 7926.3 | 168324.5 | 169889.9 | OK mism=0 reads=75068 stale_ops(mean=72983,max=147394) |
| 50/40/10 | 4 | key-split | 28573.9 | 423601.8 | 425999.0 | OK mism=0 |
| 10/10/80 | 0.4 | baseline | 145605.2 | 361232.4 | 363826.2 | OK mism=0 |
| 10/10/80 | 0.4 | elastic | 587689.2 | 851787.5 | 855239.8 | OK mism=0 reads=14894 stale_ops(mean=52956,max=102677) |
| 10/10/80 | 0.4 | key-split | 38522.8 | 542968.1 | 547405.3 | OK mism=0 |
| 10/10/80 | 1.5 | baseline | 1080529.5 | 2108566.0 | 2111196.7 | OK mism=0 |
| 10/10/80 | 1.5 | elastic | 1063341.8 | 2017721.3 | 2033326.6 | OK mism=0 reads=14894 stale_ops(mean=73366,max=148227) |
| 10/10/80 | 1.5 | key-split | 46494.4 | 620208.7 | 620783.3 | OK mism=0 |
| 10/10/80 | 4 | baseline | 1130945.1 | 2231964.0 | 2247243.2 | OK mism=0 |
| 10/10/80 | 4 | elastic | 297050.4 | 1015365.6 | 1028287.0 | OK mism=0 reads=14894 stale_ops(mean=73899,max=148858) |
| 10/10/80 | 4 | key-split | 35331.7 | 1288516.8 | 1297526.8 | OK mism=0 |
 2:00  up 1 day, 11:25, 2 users, load averages: 30.40 31.74 26.51
