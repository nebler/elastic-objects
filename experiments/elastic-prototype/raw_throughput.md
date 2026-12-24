 1:49  up 1 day, 11:15, 2 users, load averages: 29.50 29.85 20.11
# throughput m=100000 cost_ns=2000 iters=697 hot_key_share=0.5 keys=1024 reps=3 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|
| 90/9/1 | baseline actor | 1 (1) | 232667 | 446348 | 1.00 | 1.00 | 1.00 | OK |  |
| 90/9/1 | elastic | 1 (2) | 305411 | 474762 | 1.31 | 1.06 | 2.00 | OK | route=132.9Mops/s leader_ops=1067 fence_wait=97% stale_ops(mean=2575,max=10417) |
| 90/9/1 | elastic | 2 (3) | 717838 | 723587 | 3.09 | 1.62 | 3.00 | OK | route=13.4Mops/s leader_ops=1067 fence_wait=90% stale_ops(mean=8870,max=35992) |
| 90/9/1 | elastic | 4 (5) | 1295950 | 1393966 | 5.57 | 3.12 | 5.00 | OK | route=121.1Mops/s leader_ops=1067 fence_wait=73% stale_ops(mean=29978,max=62653) |
| 90/9/1 | elastic | 8 (9) | 2197756 | 2311745 | 9.45 | 5.18 | 9.00 | OK | route=116.3Mops/s leader_ops=1067 fence_wait=86% stale_ops(mean=34618,max=78426) |
| 90/9/1 | key-split | 1 (1) | 332127 | 411423 | 1.43 | 0.92 | - | OK | hottest_shard_share=100% |
| 90/9/1 | key-split | 2 (2) | 451215 | 562489 | 1.94 | 1.26 | - | OK | hottest_shard_share=75% |
| 90/9/1 | key-split | 4 (4) | 346022 | 547710 | 1.49 | 1.23 | - | OK | hottest_shard_share=62% |
| 90/9/1 | key-split | 8 (8) | 488316 | 566421 | 2.10 | 1.27 | - | OK | hottest_shard_share=56% |
| 50/40/10 | baseline actor | 1 (1) | 111682 | 191487 | 1.00 | 1.00 | 1.00 | OK |  |
| 50/40/10 | elastic | 1 (2) | 115032 | 206637 | 1.03 | 1.08 | 2.00 | OK | route=93.9Mops/s leader_ops=10068 fence_wait=74% stale_ops(mean=6534,max=27531) |
| 50/40/10 | elastic | 2 (3) | 204916 | 545817 | 1.83 | 2.85 | 3.00 | OK | route=85.2Mops/s leader_ops=10068 fence_wait=48% stale_ops(mean=20143,max=53196) |
| 50/40/10 | elastic | 4 (5) | 600755 | 975521 | 5.38 | 5.09 | 5.00 | OK | route=88.6Mops/s leader_ops=10068 fence_wait=42% stale_ops(mean=46103,max=99251) |
| 50/40/10 | elastic | 8 (9) | 682385 | 1051270 | 6.11 | 5.49 | 9.00 | OK | route=85.3Mops/s leader_ops=10068 fence_wait=27% stale_ops(mean=49934,max=99978) |
| 50/40/10 | key-split | 1 (1) | 92546 | 193306 | 0.83 | 1.01 | - | OK | hottest_shard_share=100% |
| 50/40/10 | key-split | 2 (2) | 164984 | 253476 | 1.48 | 1.32 | - | OK | hottest_shard_share=75% |
| 50/40/10 | key-split | 4 (4) | 165003 | 203171 | 1.48 | 1.06 | - | OK | hottest_shard_share=62% |
| 50/40/10 | key-split | 8 (8) | 240146 | 344442 | 2.15 | 1.80 | - | OK | hottest_shard_share=56% |
| 10/85/5 | baseline actor | 1 (1) | 85097 | 174146 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/85/5 | elastic | 1 (2) | 108835 | 165379 | 1.28 | 0.95 | 2.00 | OK | route=125.5Mops/s leader_ops=4909 fence_wait=87% stale_ops(mean=4578,max=25748) |
| 10/85/5 | elastic | 2 (3) | 277832 | 404315 | 3.26 | 2.32 | 3.00 | OK | route=115.0Mops/s leader_ops=4909 fence_wait=86% stale_ops(mean=19540,max=45980) |
| 10/85/5 | elastic | 4 (5) | 989452 | 1090940 | 11.63 | 6.26 | 5.00 | OK | route=76.2Mops/s leader_ops=4909 fence_wait=46% stale_ops(mean=46878,max=93561) |
| 10/85/5 | elastic | 8 (9) | 1225937 | 1692272 | 14.41 | 9.72 | 9.00 | OK | route=85.0Mops/s leader_ops=4909 fence_wait=67% stale_ops(mean=49784,max=99975) |
| 10/85/5 | key-split | 1 (1) | 107793 | 161267 | 1.27 | 0.93 | - | OK | hottest_shard_share=100% |
| 10/85/5 | key-split | 2 (2) | 153996 | 361152 | 1.81 | 2.07 | - | OK | hottest_shard_share=75% |
| 10/85/5 | key-split | 4 (4) | 256106 | 379483 | 3.01 | 2.18 | - | OK | hottest_shard_share=62% |
| 10/85/5 | key-split | 8 (8) | 292360 | 511560 | 3.44 | 2.94 | - | OK | hottest_shard_share=56% |
| 30/40/30 | baseline actor | 1 (1) | 185146 | 308343 | 1.00 | 1.00 | 1.00 | OK |  |
| 30/40/30 | elastic | 1 (2) | 379249 | 492824 | 2.05 | 1.60 | 2.00 | OK | route=24.2Mops/s leader_ops=29702 fence_wait=34% stale_ops(mean=15883,max=36210) |
| 30/40/30 | elastic | 2 (3) | 512289 | 544359 | 2.77 | 1.77 | 3.00 | OK | route=73.3Mops/s leader_ops=29702 fence_wait=26% stale_ops(mean=44061,max=81276) |
| 30/40/30 | elastic | 4 (5) | 481330 | 559840 | 2.60 | 1.82 | 3.37 | OK | route=49.8Mops/s leader_ops=29702 fence_wait=24% stale_ops(mean=50023,max=99760) |
| 30/40/30 | elastic | 8 (9) | 529475 | 594728 | 2.86 | 1.93 | 3.37 | OK | route=69.1Mops/s leader_ops=29702 fence_wait=16% stale_ops(mean=50065,max=99681) |
| 30/40/30 | key-split | 1 (1) | 310765 | 349737 | 1.68 | 1.13 | - | OK | hottest_shard_share=100% |
| 30/40/30 | key-split | 2 (2) | 490264 | 658628 | 2.65 | 2.14 | - | OK | hottest_shard_share=75% |
| 30/40/30 | key-split | 4 (4) | 743984 | 745745 | 4.02 | 2.42 | - | OK | hottest_shard_share=63% |
| 30/40/30 | key-split | 8 (8) | 837938 | 859275 | 4.53 | 2.79 | - | OK | hottest_shard_share=57% |
| 10/10/80 | baseline actor | 1 (1) | 263831 | 372668 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/10/80 | elastic | 1 (2) | 265252 | 271146 | 1.01 | 0.73 | 1.25 | OK | route=27.9Mops/s leader_ops=79947 fence_wait=5% stale_ops(mean=44831,max=87224) |
| 10/10/80 | elastic | 2 (3) | 276714 | 364027 | 1.05 | 0.98 | 1.25 | OK | route=40.7Mops/s leader_ops=79947 fence_wait=12% stale_ops(mean=46338,max=93463) |
| 10/10/80 | elastic | 4 (5) | 247527 | 424402 | 0.94 | 1.14 | 1.25 | OK | route=32.5Mops/s leader_ops=79947 fence_wait=11% stale_ops(mean=49785,max=99890) |
| 10/10/80 | elastic | 8 (9) | 247295 | 459198 | 0.94 | 1.23 | 1.25 | OK | route=33.6Mops/s leader_ops=79947 fence_wait=7% stale_ops(mean=49826,max=99974) |
| 10/10/80 | key-split | 1 (1) | 398894 | 435029 | 1.51 | 1.17 | - | OK | hottest_shard_share=100% |
| 10/10/80 | key-split | 2 (2) | 509399 | 571314 | 1.93 | 1.53 | - | OK | hottest_shard_share=75% |
| 10/10/80 | key-split | 4 (4) | 640761 | 715864 | 2.43 | 1.92 | - | OK | hottest_shard_share=62% |
| 10/10/80 | key-split | 8 (8) | 561830 | 946180 | 2.13 | 2.54 | - | OK | hottest_shard_share=56% |
 1:50  up 1 day, 11:16, 2 users, load averages: 30.56 30.27 20.89
