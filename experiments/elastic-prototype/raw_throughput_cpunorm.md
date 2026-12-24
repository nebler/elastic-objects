 1:57  up 1 day, 11:23, 2 users, load averages: 35.46 33.46 26.03
# throughput m=100000 cost_ns=2000 iters=777 hot_key_share=0.5 keys=1024 reps=3 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | CPU-normalized ops/s (median) | CPU-norm speedup | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 90/9/1 | baseline actor | 1 (1) | 87033 | 106852 | 1.00 | 1.00 | 1.00 | 438986 | 1.00 | OK |  |
| 90/9/1 | elastic | 1 (2) | 80786 | 134150 | 0.93 | 1.26 | 2.00 | 442002 | 1.01 | OK | route=23.9Mops/s leader_ops=1067 fence_wait=94% stale_ops(mean=792,max=5103) |
| 90/9/1 | elastic | 2 (3) | 182143 | 207373 | 2.09 | 1.94 | 3.00 | 873553 | 1.99 | OK | route=85.1Mops/s leader_ops=1067 fence_wait=79% stale_ops(mean=4481,max=21730) |
| 90/9/1 | elastic | 4 (5) | 524907 | 608678 | 6.03 | 5.70 | 5.00 | 1673271 | 3.81 | OK | route=113.3Mops/s leader_ops=1067 fence_wait=66% stale_ops(mean=14585,max=50438) |
| 90/9/1 | elastic | 8 (9) | 1016037 | 1390699 | 11.67 | 13.02 | 9.00 | 3459943 | 7.88 | OK | route=116.3Mops/s leader_ops=1067 fence_wait=26% stale_ops(mean=35631,max=75561) |
| 90/9/1 | key-split | 1 (1) | 87950 | 122747 | 1.01 | 1.15 | - | 458951 | 1.05 | OK | hottest_shard_share=100% |
| 90/9/1 | key-split | 2 (2) | 131719 | 184240 | 1.51 | 1.72 | - | 588472 | 1.34 | OK | hottest_shard_share=75% |
| 90/9/1 | key-split | 4 (4) | 133979 | 310108 | 1.54 | 2.90 | - | 713124 | 1.62 | OK | hottest_shard_share=62% |
| 90/9/1 | key-split | 8 (8) | 164606 | 251941 | 1.89 | 2.36 | - | 773170 | 1.76 | OK | hottest_shard_share=56% |
| 50/40/10 | baseline actor | 1 (1) | 139559 | 394251 | 1.00 | 1.00 | 1.00 | 442748 | 1.00 | OK |  |
| 50/40/10 | elastic | 1 (2) | 114134 | 385214 | 0.82 | 0.98 | 2.00 | 501587 | 1.13 | OK | route=46.9Mops/s leader_ops=10068 fence_wait=79% stale_ops(mean=1429,max=9770) |
| 50/40/10 | elastic | 2 (3) | 303309 | 364088 | 2.17 | 0.92 | 3.00 | 1008338 | 2.28 | OK | route=110.0Mops/s leader_ops=10068 fence_wait=67% stale_ops(mean=16293,max=37419) |
| 50/40/10 | elastic | 4 (5) | 805914 | 876585 | 5.77 | 2.22 | 5.00 | 1811444 | 4.09 | OK | route=105.7Mops/s leader_ops=10068 fence_wait=25% stale_ops(mean=44395,max=87703) |
| 50/40/10 | elastic | 8 (9) | 751669 | 987473 | 5.39 | 2.50 | 9.00 | 3431925 | 7.75 | OK | route=103.4Mops/s leader_ops=10068 fence_wait=42% stale_ops(mean=49098,max=98722) |
| 50/40/10 | key-split | 1 (1) | 202808 | 270532 | 1.45 | 0.69 | - | 446153 | 1.01 | OK | hottest_shard_share=100% |
| 50/40/10 | key-split | 2 (2) | 330617 | 469623 | 2.37 | 1.19 | - | 602294 | 1.36 | OK | hottest_shard_share=75% |
| 50/40/10 | key-split | 4 (4) | 385543 | 605545 | 2.76 | 1.54 | - | 689875 | 1.56 | OK | hottest_shard_share=62% |
| 50/40/10 | key-split | 8 (8) | 262334 | 714627 | 1.88 | 1.81 | - | 767482 | 1.73 | OK | hottest_shard_share=56% |
| 10/85/5 | baseline actor | 1 (1) | 225077 | 384474 | 1.00 | 1.00 | 1.00 | 429347 | 1.00 | OK |  |
| 10/85/5 | elastic | 1 (2) | 193950 | 341500 | 0.86 | 0.89 | 2.00 | 447912 | 1.04 | OK | route=124.8Mops/s leader_ops=4909 fence_wait=90% stale_ops(mean=74,max=1189) |
| 10/85/5 | elastic | 2 (3) | 501111 | 634233 | 2.23 | 1.65 | 3.00 | 901159 | 2.10 | OK | route=127.4Mops/s leader_ops=4909 fence_wait=87% stale_ops(mean=5787,max=24414) |
| 10/85/5 | elastic | 4 (5) | 1057227 | 1294033 | 4.70 | 3.37 | 5.00 | 1685895 | 3.93 | OK | route=111.8Mops/s leader_ops=4909 fence_wait=83% stale_ops(mean=9168,max=19520) |
| 10/85/5 | elastic | 8 (9) | 1344210 | 2205169 | 5.97 | 5.74 | 9.00 | 3341269 | 7.78 | OK | route=112.2Mops/s leader_ops=4909 fence_wait=68% stale_ops(mean=37532,max=72374) |
| 10/85/5 | key-split | 1 (1) | 255250 | 343338 | 1.13 | 0.89 | - | 413816 | 0.96 | OK | hottest_shard_share=100% |
| 10/85/5 | key-split | 2 (2) | 426962 | 532171 | 1.90 | 1.38 | - | 578048 | 1.35 | OK | hottest_shard_share=75% |
| 10/85/5 | key-split | 4 (4) | 545881 | 637835 | 2.43 | 1.66 | - | 685458 | 1.60 | OK | hottest_shard_share=62% |
| 10/85/5 | key-split | 8 (8) | 614508 | 705521 | 2.73 | 1.84 | - | 758351 | 1.77 | OK | hottest_shard_share=56% |
| 30/40/30 | baseline actor | 1 (1) | 541229 | 552230 | 1.00 | 1.00 | 1.00 | 545687 | 1.00 | OK |  |
| 30/40/30 | elastic | 1 (2) | 766227 | 776156 | 1.42 | 1.41 | 2.00 | 774962 | 1.42 | OK | route=103.0Mops/s leader_ops=29702 fence_wait=56% stale_ops(mean=24,max=89) |
| 30/40/30 | elastic | 2 (3) | 1413834 | 1450039 | 2.61 | 2.63 | 3.00 | 1478221 | 2.71 | OK | route=105.4Mops/s leader_ops=29702 fence_wait=20% stale_ops(mean=761,max=3250) |
| 30/40/30 | elastic | 4 (5) | 1369234 | 1419901 | 2.53 | 2.57 | 3.37 | 1528823 | 2.80 | OK | route=97.9Mops/s leader_ops=29702 fence_wait=21% stale_ops(mean=31486,max=62643) |
| 30/40/30 | elastic | 8 (9) | 1270386 | 1275777 | 2.35 | 2.31 | 3.37 | 1637121 | 3.00 | OK | route=100.6Mops/s leader_ops=29702 fence_wait=27% stale_ops(mean=49440,max=98726) |
| 30/40/30 | key-split | 1 (1) | 545495 | 554794 | 1.01 | 1.00 | - | 558964 | 1.02 | OK | hottest_shard_share=100% |
| 30/40/30 | key-split | 2 (2) | 736224 | 737043 | 1.36 | 1.33 | - | 745632 | 1.37 | OK | hottest_shard_share=75% |
| 30/40/30 | key-split | 4 (4) | 880088 | 882203 | 1.63 | 1.60 | - | 896491 | 1.64 | OK | hottest_shard_share=63% |
| 30/40/30 | key-split | 8 (8) | 958717 | 974035 | 1.77 | 1.76 | - | 994525 | 1.82 | OK | hottest_shard_share=57% |
| 10/10/80 | baseline actor | 1 (1) | 557690 | 560640 | 1.00 | 1.00 | 1.00 | 562224 | 1.00 | OK |  |
| 10/10/80 | elastic | 1 (2) | 642864 | 648188 | 1.15 | 1.16 | 1.25 | 652224 | 1.16 | OK | route=54.0Mops/s leader_ops=79947 fence_wait=3% stale_ops(mean=38187,max=76632) |
| 10/10/80 | elastic | 2 (3) | 636799 | 646381 | 1.14 | 1.15 | 1.25 | 645880 | 1.15 | OK | route=57.3Mops/s leader_ops=79947 fence_wait=3% stale_ops(mean=44208,max=88759) |
| 10/10/80 | elastic | 4 (5) | 618854 | 626553 | 1.11 | 1.12 | 1.25 | 631358 | 1.12 | OK | route=51.0Mops/s leader_ops=79947 fence_wait=4% stale_ops(mean=47467,max=95393) |
| 10/10/80 | elastic | 8 (9) | 607371 | 609567 | 1.09 | 1.09 | 1.25 | 622671 | 1.11 | OK | route=59.0Mops/s leader_ops=79947 fence_wait=6% stale_ops(mean=49180,max=98983) |
| 10/10/80 | key-split | 1 (1) | 547274 | 548693 | 0.98 | 0.98 | - | 559769 | 1.00 | OK | hottest_shard_share=100% |
| 10/10/80 | key-split | 2 (2) | 733588 | 737926 | 1.32 | 1.32 | - | 745548 | 1.33 | OK | hottest_shard_share=75% |
| 10/10/80 | key-split | 4 (4) | 878770 | 888343 | 1.58 | 1.58 | - | 898425 | 1.60 | OK | hottest_shard_share=62% |
| 10/10/80 | key-split | 8 (8) | 976794 | 982343 | 1.75 | 1.75 | - | 997833 | 1.77 | OK | hottest_shard_share=56% |
 1:58  up 1 day, 11:23, 2 users, load averages: 31.39 32.85 26.24
