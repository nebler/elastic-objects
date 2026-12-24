 1:54  up 1 day, 11:20, 2 users, load averages: 42.83 34.79 24.80
# throughput m=100000 cost_ns=2000 iters=644 hot_key_share=0 keys=1024 reps=3 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|
| 90/9/1 | baseline actor | 1 (1) | 64760 | 89389 | 1.00 | 1.00 | 1.00 | OK |  |
| 90/9/1 | elastic | 1 (2) | 75052 | 78495 | 1.16 | 0.88 | 2.00 | OK | route=21.7Mops/s leader_ops=1115 fence_wait=88% stale_ops(mean=1671,max=14582) |
| 90/9/1 | elastic | 2 (3) | 196198 | 207267 | 3.03 | 2.32 | 3.00 | OK | route=76.4Mops/s leader_ops=1115 fence_wait=97% stale_ops(mean=4712,max=21005) |
| 90/9/1 | elastic | 4 (5) | 578714 | 637359 | 8.94 | 7.13 | 5.00 | OK | route=5.1Mops/s leader_ops=1115 fence_wait=56% stale_ops(mean=29878,max=61982) |
| 90/9/1 | elastic | 8 (9) | 1319339 | 1440732 | 20.37 | 16.12 | 9.00 | OK | route=45.5Mops/s leader_ops=1115 fence_wait=40% stale_ops(mean=39216,max=86396) |
| 90/9/1 | key-split | 1 (1) | 73954 | 88363 | 1.14 | 0.99 | - | OK | hottest_shard_share=100% |
| 90/9/1 | key-split | 2 (2) | 190076 | 251075 | 2.94 | 2.81 | - | OK | hottest_shard_share=50% |
| 90/9/1 | key-split | 4 (4) | 700547 | 880381 | 10.82 | 9.85 | - | OK | hottest_shard_share=25% |
| 90/9/1 | key-split | 8 (8) | 2236901 | 3058654 | 34.54 | 34.22 | - | OK | hottest_shard_share=13% |
| 50/40/10 | baseline actor | 1 (1) | 99246 | 129613 | 1.00 | 1.00 | 1.00 | OK |  |
| 50/40/10 | elastic | 1 (2) | 128073 | 133066 | 1.29 | 1.03 | 2.00 | OK | route=108.3Mops/s leader_ops=9991 fence_wait=76% stale_ops(mean=9542,max=32029) |
| 50/40/10 | elastic | 2 (3) | 295095 | 447632 | 2.97 | 3.45 | 3.00 | OK | route=109.7Mops/s leader_ops=9991 fence_wait=68% stale_ops(mean=7260,max=22526) |
| 50/40/10 | elastic | 4 (5) | 519863 | 1025391 | 5.24 | 7.91 | 5.00 | OK | route=67.4Mops/s leader_ops=9991 fence_wait=56% stale_ops(mean=42041,max=80794) |
| 50/40/10 | elastic | 8 (9) | 629287 | 868961 | 6.34 | 6.70 | 9.00 | OK | route=92.6Mops/s leader_ops=9991 fence_wait=31% stale_ops(mean=49754,max=99783) |
| 50/40/10 | key-split | 1 (1) | 105504 | 150437 | 1.06 | 1.16 | - | OK | hottest_shard_share=100% |
| 50/40/10 | key-split | 2 (2) | 302016 | 588743 | 3.04 | 4.54 | - | OK | hottest_shard_share=50% |
| 50/40/10 | key-split | 4 (4) | 1147971 | 1373865 | 11.57 | 10.60 | - | OK | hottest_shard_share=25% |
| 50/40/10 | key-split | 8 (8) | 2238011 | 2548550 | 22.55 | 19.66 | - | OK | hottest_shard_share=13% |
| 10/85/5 | baseline actor | 1 (1) | 160815 | 485091 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/85/5 | elastic | 1 (2) | 155983 | 478733 | 0.97 | 0.99 | 2.00 | OK | route=89.6Mops/s leader_ops=5061 fence_wait=93% stale_ops(mean=72,max=1918) |
| 10/85/5 | elastic | 2 (3) | 442246 | 935700 | 2.75 | 1.93 | 3.00 | OK | route=100.5Mops/s leader_ops=5061 fence_wait=74% stale_ops(mean=3439,max=13429) |
| 10/85/5 | elastic | 4 (5) | 1217103 | 1578648 | 7.57 | 3.25 | 5.00 | OK | route=112.4Mops/s leader_ops=5061 fence_wait=71% stale_ops(mean=44496,max=88311) |
| 10/85/5 | elastic | 8 (9) | 1528611 | 1699954 | 9.51 | 3.50 | 9.00 | OK | route=112.0Mops/s leader_ops=5061 fence_wait=59% stale_ops(mean=50084,max=99999) |
| 10/85/5 | key-split | 1 (1) | 174043 | 190309 | 1.08 | 0.39 | - | OK | hottest_shard_share=100% |
| 10/85/5 | key-split | 2 (2) | 412329 | 856636 | 2.56 | 1.77 | - | OK | hottest_shard_share=50% |
| 10/85/5 | key-split | 4 (4) | 1449466 | 1643323 | 9.01 | 3.39 | - | OK | hottest_shard_share=25% |
| 10/85/5 | key-split | 8 (8) | 3097002 | 3138207 | 19.26 | 6.47 | - | OK | hottest_shard_share=13% |
| 30/40/30 | baseline actor | 1 (1) | 312095 | 399525 | 1.00 | 1.00 | 1.00 | OK |  |
| 30/40/30 | elastic | 1 (2) | 432515 | 468114 | 1.39 | 1.17 | 2.00 | OK | route=14.2Mops/s leader_ops=29943 fence_wait=29% stale_ops(mean=2109,max=10490) |
| 30/40/30 | elastic | 2 (3) | 744471 | 821103 | 2.39 | 2.06 | 3.00 | OK | route=32.2Mops/s leader_ops=29943 fence_wait=42% stale_ops(mean=27972,max=43552) |
| 30/40/30 | elastic | 4 (5) | 761870 | 1070516 | 2.44 | 2.68 | 3.34 | OK | route=58.8Mops/s leader_ops=29943 fence_wait=27% stale_ops(mean=37978,max=72273) |
| 30/40/30 | elastic | 8 (9) | 464595 | 1164799 | 1.49 | 2.92 | 3.34 | OK | route=70.6Mops/s leader_ops=29943 fence_wait=27% stale_ops(mean=49870,max=99832) |
| 30/40/30 | key-split | 1 (1) | 458827 | 603323 | 1.47 | 1.51 | - | OK | hottest_shard_share=100% |
| 30/40/30 | key-split | 2 (2) | 889239 | 1187157 | 2.85 | 2.97 | - | OK | hottest_shard_share=50% |
| 30/40/30 | key-split | 4 (4) | 1732292 | 1827374 | 5.55 | 4.57 | - | OK | hottest_shard_share=25% |
| 30/40/30 | key-split | 8 (8) | 2257394 | 2590064 | 7.23 | 6.48 | - | OK | hottest_shard_share=13% |
| 10/10/80 | baseline actor | 1 (1) | 404806 | 419171 | 1.00 | 1.00 | 1.00 | OK |  |
| 10/10/80 | elastic | 1 (2) | 318610 | 543914 | 0.79 | 1.30 | 1.25 | OK | route=40.8Mops/s leader_ops=79956 fence_wait=3% stale_ops(mean=39492,max=78005) |
| 10/10/80 | elastic | 2 (3) | 271335 | 441360 | 0.67 | 1.05 | 1.25 | OK | route=30.5Mops/s leader_ops=79956 fence_wait=4% stale_ops(mean=50374,max=99997) |
| 10/10/80 | elastic | 4 (5) | 241676 | 528480 | 0.60 | 1.26 | 1.25 | OK | route=33.9Mops/s leader_ops=79956 fence_wait=9% stale_ops(mean=50374,max=99997) |
| 10/10/80 | elastic | 8 (9) | 406838 | 434752 | 1.01 | 1.04 | 1.25 | OK | route=1.8Mops/s leader_ops=79956 fence_wait=7% stale_ops(mean=50339,max=99954) |
| 10/10/80 | key-split | 1 (1) | 270170 | 367352 | 0.67 | 0.88 | - | OK | hottest_shard_share=100% |
| 10/10/80 | key-split | 2 (2) | 766827 | 833593 | 1.89 | 1.99 | - | OK | hottest_shard_share=50% |
| 10/10/80 | key-split | 4 (4) | 1461300 | 1759559 | 3.61 | 4.20 | - | OK | hottest_shard_share=25% |
| 10/10/80 | key-split | 8 (8) | 2708299 | 3338123 | 6.69 | 7.96 | - | OK | hottest_shard_share=13% |
 1:55  up 1 day, 11:21, 2 users, load averages: 38.87 34.99 25.45
