 1:51  up 1 day, 11:16, 2 users, load averages: 24.93 28.99 20.64
# latency (open loop) m=150000 cost_ns=2000 N=8 hot=0.5; offered load as multiple of 1-thread capacity (500000 ops/s)
| mix | offered x | system | p50 us | p99 us | p99.9 us | correctness |
|---|---|---|---|---|---|---|
| 90/9/1 | 0.4 | baseline | 3.2 | 9929.9 | 10963.0 | OK mism=0 |
| 90/9/1 | 0.4 | elastic | 3.3 | 7356.5 | 18519.0 | OK mism=0 reads=134991 stale_ops(mean=494,max=4548) |
| 90/9/1 | 0.4 | key-split | 3.2 | 14894.5 | 19080.7 | OK mism=0 |
| 90/9/1 | 1.5 | baseline | 126670.0 | 244907.3 | 247219.0 | OK mism=0 |
| 90/9/1 | 1.5 | elastic | 3.3 | 20441.3 | 23283.0 | OK mism=0 reads=134991 stale_ops(mean=5262,max=26423) |
| 90/9/1 | 1.5 | key-split | 7153.3 | 74688.2 | 75468.4 | OK mism=0 |
| 90/9/1 | 4 | baseline | 174508.7 | 339282.3 | 342259.2 | OK mism=0 |
| 90/9/1 | 4 | elastic | 82.2 | 31460.9 | 31990.9 | OK mism=0 reads=134991 stale_ops(mean=28675,max=65140) |
| 90/9/1 | 4 | key-split | 17518.7 | 157214.5 | 159633.7 | OK mism=0 |
| 50/40/10 | 0.4 | baseline | 2.5 | 13.6 | 77.6 | OK mism=0 |
| 50/40/10 | 0.4 | elastic | 3.3 | 2366.6 | 5005.7 | OK mism=0 reads=75068 stale_ops(mean=109,max=1581) |
| 50/40/10 | 0.4 | key-split | 3.2 | 591.0 | 1499.6 | OK mism=0 |
| 50/40/10 | 1.5 | baseline | 64821.0 | 124844.4 | 125948.8 | OK mism=0 |
| 50/40/10 | 1.5 | elastic | 2.3 | 111.1 | 352.7 | OK mism=0 reads=75068 stale_ops(mean=38,max=463) |
| 50/40/10 | 1.5 | key-split | 3.0 | 309.8 | 415.7 | OK mism=0 |
| 50/40/10 | 4 | baseline | 123921.6 | 245354.4 | 247551.2 | OK mism=0 |
| 50/40/10 | 4 | elastic | 2.3 | 319.1 | 784.8 | OK mism=0 reads=75068 stale_ops(mean=254,max=1919) |
| 50/40/10 | 4 | key-split | 12731.8 | 106307.2 | 107984.8 | OK mism=0 |
| 10/10/80 | 0.4 | baseline | 2.2 | 8.4 | 29.8 | OK mism=0 |
| 10/10/80 | 0.4 | elastic | 2.3 | 940.0 | 1680.7 | OK mism=0 reads=14894 stale_ops(mean=18,max=384) |
| 10/10/80 | 0.4 | key-split | 2.2 | 7975.0 | 15699.6 | OK mism=0 |
| 10/10/80 | 1.5 | baseline | 116978.3 | 299061.5 | 301668.5 | OK mism=0 |
| 10/10/80 | 1.5 | elastic | 149023.0 | 206757.8 | 207698.9 | OK mism=0 reads=14894 stale_ops(mean=55263,max=103720) |
| 10/10/80 | 1.5 | key-split | 2.9 | 273.2 | 625.5 | OK mism=0 |
| 10/10/80 | 4 | baseline | 123875.4 | 245901.4 | 248143.5 | OK mism=0 |
| 10/10/80 | 4 | elastic | 89965.1 | 217491.3 | 219803.8 | OK mism=0 reads=14894 stale_ops(mean=57747,max=116164) |
| 10/10/80 | 4 | key-split | 12359.4 | 104040.4 | 105750.1 | OK mism=0 |
 1:51  up 1 day, 11:16, 2 users, load averages: 22.34 28.30 20.50
