 1:55  up 1 day, 11:21, 2 users, load averages: 38.87 34.99 25.45
# throughput m=20000 cost_ns=20000 iters=5995 hot_key_share=0.5 keys=1024 reps=3 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|
| 90/9/1 | baseline actor | 1 (1) | 46723 | 48148 | 1.00 | 1.00 | 1.00 | OK |  |
| 90/9/1 | elastic | 1 (2) | 56952 | 59686 | 1.22 | 1.24 | 2.00 | OK | route=22.2Mops/s leader_ops=202 fence_wait=98% stale_ops(mean=80,max=259) |
| 90/9/1 | elastic | 2 (3) | 123360 | 142034 | 2.64 | 2.95 | 3.00 | OK | route=152.1Mops/s leader_ops=202 fence_wait=97% stale_ops(mean=88,max=304) |
| 90/9/1 | elastic | 4 (5) | 193421 | 281851 | 4.14 | 5.85 | 5.00 | OK | route=150.0Mops/s leader_ops=202 fence_wait=95% stale_ops(mean=127,max=451) |
| 90/9/1 | elastic | 8 (9) | 273054 | 405101 | 5.84 | 8.41 | 9.00 | OK | route=144.5Mops/s leader_ops=202 fence_wait=87% stale_ops(mean=2112,max=7927) |
| 90/9/1 | key-split | 1 (1) | 51744 | 63604 | 1.11 | 1.32 | - | OK | hottest_shard_share=100% |
| 90/9/1 | key-split | 2 (2) | 48126 | 95628 | 1.03 | 1.99 | - | OK | hottest_shard_share=74% |
| 90/9/1 | key-split | 4 (4) | 64025 | 112763 | 1.37 | 2.34 | - | OK | hottest_shard_share=62% |
| 90/9/1 | key-split | 8 (8) | 74182 | 88261 | 1.59 | 1.83 | - | OK | hottest_shard_share=56% |
| 50/40/10 | baseline actor | 1 (1) | 49674 | 50118 | 1.00 | 1.00 | 1.00 | OK |  |
| 50/40/10 | elastic | 1 (2) | 54106 | 64329 | 1.09 | 1.28 | 2.00 | OK | route=110.8Mops/s leader_ops=2010 fence_wait=88% stale_ops(mean=13,max=115) |
| 50/40/10 | elastic | 2 (3) | 104553 | 120194 | 2.10 | 2.40 | 3.00 | OK | route=97.5Mops/s leader_ops=2010 fence_wait=77% stale_ops(mean=78,max=241) |
| 50/40/10 | elastic | 4 (5) | 200385 | 229794 | 4.03 | 4.59 | 5.00 | OK | route=101.7Mops/s leader_ops=2010 fence_wait=58% stale_ops(mean=328,max=2006) |
| 50/40/10 | elastic | 8 (9) | 261080 | 284841 | 5.26 | 5.68 | 9.00 | OK | route=91.4Mops/s leader_ops=2010 fence_wait=31% stale_ops(mean=4824,max=10395) |
| 50/40/10 | key-split | 1 (1) | 50731 | 63935 | 1.02 | 1.28 | - | OK | hottest_shard_share=100% |
| 50/40/10 | key-split | 2 (2) | 82125 | 95123 | 1.65 | 1.90 | - | OK | hottest_shard_share=75% |
| 50/40/10 | key-split | 4 (4) | 112381 | 113241 | 2.26 | 2.26 | - | OK | hottest_shard_share=62% |
| 50/40/10 | key-split | 8 (8) | 118774 | 125578 | 2.39 | 2.51 | - | OK | hottest_shard_share=56% |
| 10/85/5 | baseline actor | 1 (1) | 53951 | 70900 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/85/5 | elastic | 1 (2) | 61309 | 63346 | 1.14 | 0.89 | 2.00 | OK | route=116.8Mops/s leader_ops=945 fence_wait=95% stale_ops(mean=24,max=158) |
| 10/85/5 | elastic | 2 (3) | 116927 | 148026 | 2.17 | 2.09 | 3.00 | OK | route=139.6Mops/s leader_ops=945 fence_wait=90% stale_ops(mean=73,max=284) |
| 10/85/5 | elastic | 4 (5) | 191593 | 270384 | 3.55 | 3.81 | 5.00 | OK | route=126.5Mops/s leader_ops=945 fence_wait=80% stale_ops(mean=119,max=476) |
| 10/85/5 | elastic | 8 (9) | 246649 | 390717 | 4.57 | 5.51 | 9.00 | OK | route=127.6Mops/s leader_ops=945 fence_wait=18% stale_ops(mean=4428,max=10340) |
| 10/85/5 | key-split | 1 (1) | 49882 | 61236 | 0.92 | 0.86 | - | OK | hottest_shard_share=100% |
| 10/85/5 | key-split | 2 (2) | 65645 | 68312 | 1.22 | 0.96 | - | OK | hottest_shard_share=75% |
| 10/85/5 | key-split | 4 (4) | 36302 | 91154 | 0.67 | 1.29 | - | OK | hottest_shard_share=62% |
| 10/85/5 | key-split | 8 (8) | 73122 | 84716 | 1.36 | 1.19 | - | OK | hottest_shard_share=56% |
| 30/40/30 | baseline actor | 1 (1) | 36910 | 47421 | 1.00 | 1.00 | 1.00 | OK |  |
| 30/40/30 | elastic | 1 (2) | 54295 | 57908 | 1.47 | 1.22 | 2.00 | OK | route=69.1Mops/s leader_ops=5972 fence_wait=38% stale_ops(mean=440,max=1984) |
| 30/40/30 | elastic | 2 (3) | 113870 | 155483 | 3.09 | 3.28 | 3.00 | OK | route=65.5Mops/s leader_ops=5972 fence_wait=18% stale_ops(mean=1854,max=6611) |
| 30/40/30 | elastic | 4 (5) | 108364 | 150391 | 2.94 | 3.17 | 3.35 | OK | route=65.9Mops/s leader_ops=5972 fence_wait=9% stale_ops(mean=5667,max=11730) |
| 30/40/30 | elastic | 8 (9) | 95158 | 105916 | 2.58 | 2.23 | 3.35 | OK | route=6.9Mops/s leader_ops=5972 fence_wait=11% stale_ops(mean=8596,max=17876) |
| 30/40/30 | key-split | 1 (1) | 31204 | 39989 | 0.85 | 0.84 | - | OK | hottest_shard_share=100% |
| 30/40/30 | key-split | 2 (2) | 49750 | 61758 | 1.35 | 1.30 | - | OK | hottest_shard_share=75% |
| 30/40/30 | key-split | 4 (4) | 53131 | 79128 | 1.44 | 1.67 | - | OK | hottest_shard_share=63% |
| 30/40/30 | key-split | 8 (8) | 60214 | 85454 | 1.63 | 1.80 | - | OK | hottest_shard_share=57% |
| 10/10/80 | baseline actor | 1 (1) | 39282 | 39698 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/10/80 | elastic | 1 (2) | 53152 | 61417 | 1.35 | 1.55 | 1.25 | OK | route=45.7Mops/s leader_ops=15978 fence_wait=1% stale_ops(mean=7412,max=14932) |
| 10/10/80 | elastic | 2 (3) | 57353 | 61932 | 1.46 | 1.56 | 1.25 | OK | route=42.3Mops/s leader_ops=15978 fence_wait=1% stale_ops(mean=8870,max=17780) |
| 10/10/80 | elastic | 4 (5) | 55395 | 79595 | 1.41 | 2.00 | 1.25 | OK | route=49.2Mops/s leader_ops=15978 fence_wait=1% stale_ops(mean=9303,max=18712) |
| 10/10/80 | elastic | 8 (9) | 59355 | 86582 | 1.51 | 2.18 | 1.25 | OK | route=64.3Mops/s leader_ops=15978 fence_wait=1% stale_ops(mean=9667,max=19432) |
| 10/10/80 | key-split | 1 (1) | 52935 | 71257 | 1.35 | 1.79 | - | OK | hottest_shard_share=100% |
| 10/10/80 | key-split | 2 (2) | 73678 | 90740 | 1.88 | 2.29 | - | OK | hottest_shard_share=75% |
| 10/10/80 | key-split | 4 (4) | 79305 | 83436 | 2.02 | 2.10 | - | OK | hottest_shard_share=62% |
| 10/10/80 | key-split | 8 (8) | 78253 | 93254 | 1.99 | 2.35 | - | OK | hottest_shard_share=56% |
 1:56  up 1 day, 11:21, 2 users, load averages: 28.95 32.96 25.14
