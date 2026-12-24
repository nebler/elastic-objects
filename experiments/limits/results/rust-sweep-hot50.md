# throughput m=60000 cost_ns=2000 iters=1011 hot_key_share=0.5 keys=1024 reps=5 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | CPU-normalized ops/s (median) | CPU-norm speedup | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| x=0.05 | baseline actor | 1 (1) | 283186 | 364550 | 1.00 | 1.00 | 1.00 | 344341 | 1.00 | OK |  |
| x=0.05 | elastic | 2 (3) | 581121 | 829101 | 2.05 | 2.27 | 3.00 | 729313 | 2.12 | OK | route=171.4Mops/s leader_ops=3076 fence_wait=88% stale_ops(mean=105,max=457) |
| x=0.05 | elastic | 4 (5) | 954495 | 1433130 | 3.37 | 3.93 | 5.00 | 1380006 | 4.01 | OK | route=165.7Mops/s leader_ops=3076 fence_wait=77% stale_ops(mean=540,max=2256) |
| x=0.05 | elastic | 8 (9) | 1436399 | 2334979 | 5.07 | 6.41 | 9.00 | 2711737 | 7.88 | OK | route=147.4Mops/s leader_ops=3076 fence_wait=64% stale_ops(mean=8189,max=16418) |
| x=0.05 | key-split | 2 (2) | 384156 | 454095 | 1.36 | 1.25 | - | 425046 | 1.23 | OK | hottest_shard_share=75% |
| x=0.05 | key-split | 4 (4) | 470034 | 591753 | 1.66 | 1.62 | - | 561376 | 1.63 | OK | hottest_shard_share=63% |
| x=0.05 | key-split | 8 (8) | 501430 | 662544 | 1.77 | 1.82 | - | 584041 | 1.70 | OK | hottest_shard_share=57% |
| x=0.1 | baseline actor | 1 (1) | 364442 | 412773 | 1.00 | 1.00 | 1.00 | 376020 | 1.00 | OK |  |
| x=0.1 | elastic | 2 (3) | 855289 | 891576 | 2.35 | 2.16 | 3.00 | 926091 | 2.46 | OK | route=155.6Mops/s leader_ops=6151 fence_wait=77% stale_ops(mean=78,max=400) |
| x=0.1 | elastic | 4 (5) | 1338488 | 1684417 | 3.67 | 4.08 | 5.00 | 1785477 | 4.75 | OK | route=153.0Mops/s leader_ops=6151 fence_wait=55% stale_ops(mean=310,max=2058) |
| x=0.1 | elastic | 8 (9) | 1718256 | 2043002 | 4.71 | 4.95 | 9.00 | 2736295 | 7.28 | OK | route=150.5Mops/s leader_ops=6151 fence_wait=47% stale_ops(mean=18152,max=43573) |
| x=0.1 | key-split | 2 (2) | 449034 | 541577 | 1.23 | 1.31 | - | 479102 | 1.27 | OK | hottest_shard_share=75% |
| x=0.1 | key-split | 4 (4) | 516544 | 635698 | 1.42 | 1.54 | - | 542686 | 1.44 | OK | hottest_shard_share=63% |
| x=0.1 | key-split | 8 (8) | 576119 | 739135 | 1.58 | 1.79 | - | 634538 | 1.69 | OK | hottest_shard_share=57% |
| x=0.15 | baseline actor | 1 (1) | 356358 | 379793 | 1.00 | 1.00 | 1.00 | 372622 | 1.00 | OK |  |
| x=0.15 | elastic | 2 (3) | 818185 | 924861 | 2.30 | 2.44 | 3.00 | 876944 | 2.35 | OK | route=124.1Mops/s leader_ops=9013 fence_wait=64% stale_ops(mean=118,max=568) |
| x=0.15 | elastic | 4 (5) | 845783 | 1517361 | 2.37 | 4.00 | 5.00 | 1577396 | 4.23 | OK | route=120.7Mops/s leader_ops=9013 fence_wait=33% stale_ops(mean=799,max=2796) |
| x=0.15 | elastic | 8 (9) | 1049062 | 1454982 | 2.94 | 3.83 | 6.66 | 1754854 | 4.71 | OK | route=121.2Mops/s leader_ops=9013 fence_wait=30% stale_ops(mean=20935,max=42703) |
| x=0.15 | key-split | 2 (2) | 455013 | 472245 | 1.28 | 1.24 | - | 471415 | 1.27 | OK | hottest_shard_share=75% |
| x=0.15 | key-split | 4 (4) | 597984 | 651139 | 1.68 | 1.71 | - | 616965 | 1.66 | OK | hottest_shard_share=63% |
| x=0.15 | key-split | 8 (8) | 575200 | 717272 | 1.61 | 1.89 | - | 647551 | 1.74 | OK | hottest_shard_share=56% |
| x=0.2 | baseline actor | 1 (1) | 357732 | 417980 | 1.00 | 1.00 | 1.00 | 376356 | 1.00 | OK |  |
| x=0.2 | elastic | 2 (3) | 860674 | 988013 | 2.41 | 2.36 | 3.00 | 926556 | 2.46 | OK | route=58.9Mops/s leader_ops=11865 fence_wait=12% stale_ops(mean=17575,max=33418) |
| x=0.2 | elastic | 4 (5) | 975373 | 1405258 | 2.73 | 3.36 | 5.00 | 1486064 | 3.95 | OK | route=72.4Mops/s leader_ops=11865 fence_wait=28% stale_ops(mean=26703,max=51247) |
| x=0.2 | elastic | 8 (9) | 648252 | 1217369 | 1.81 | 2.91 | 5.06 | 1370111 | 3.64 | OK | route=79.5Mops/s leader_ops=11865 fence_wait=36% stale_ops(mean=28731,max=58687) |
| x=0.2 | key-split | 2 (2) | 449601 | 500439 | 1.26 | 1.20 | - | 474315 | 1.26 | OK | hottest_shard_share=75% |
| x=0.2 | key-split | 4 (4) | 548527 | 653858 | 1.53 | 1.56 | - | 567953 | 1.51 | OK | hottest_shard_share=62% |
| x=0.2 | key-split | 8 (8) | 584475 | 742441 | 1.63 | 1.78 | - | 619581 | 1.65 | OK | hottest_shard_share=56% |
| x=0.25 | baseline actor | 1 (1) | 405977 | 414610 | 1.00 | 1.00 | 1.00 | 418178 | 1.00 | OK |  |
| x=0.25 | elastic | 2 (3) | 1037191 | 1044396 | 2.55 | 2.52 | 3.00 | 1092308 | 2.61 | OK | route=73.1Mops/s leader_ops=14828 fence_wait=39% stale_ops(mean=1427,max=5823) |
| x=0.25 | elastic | 4 (5) | 1228923 | 1319484 | 3.03 | 3.18 | 4.05 | 1429669 | 3.42 | OK | route=67.6Mops/s leader_ops=14828 fence_wait=48% stale_ops(mean=23746,max=52207) |
| x=0.25 | elastic | 8 (9) | 1096193 | 1233424 | 2.70 | 2.97 | 4.05 | 1444927 | 3.46 | OK | route=65.5Mops/s leader_ops=14828 fence_wait=20% stale_ops(mean=28058,max=55537) |
| x=0.25 | key-split | 2 (2) | 420826 | 561258 | 1.04 | 1.35 | - | 488225 | 1.17 | OK | hottest_shard_share=75% |
| x=0.25 | key-split | 4 (4) | 513683 | 669641 | 1.27 | 1.62 | - | 550246 | 1.32 | OK | hottest_shard_share=62% |
| x=0.25 | key-split | 8 (8) | 604809 | 729730 | 1.49 | 1.76 | - | 642248 | 1.54 | OK | hottest_shard_share=56% |
| x=0.3 | baseline actor | 1 (1) | 421362 | 429124 | 1.00 | 1.00 | 1.00 | 430186 | 1.00 | OK |  |
| x=0.3 | elastic | 2 (3) | 1126376 | 1131952 | 2.67 | 2.64 | 3.00 | 1178974 | 2.74 | OK | route=95.9Mops/s leader_ops=17920 fence_wait=17% stale_ops(mean=323,max=1119) |
| x=0.3 | elastic | 4 (5) | 1101845 | 1147635 | 2.61 | 2.67 | 3.35 | 1222197 | 2.84 | OK | route=93.8Mops/s leader_ops=17920 fence_wait=17% stale_ops(mean=16920,max=35250) |
| x=0.3 | elastic | 8 (9) | 1025713 | 1062807 | 2.43 | 2.48 | 3.35 | 1247902 | 2.90 | OK | route=95.8Mops/s leader_ops=17920 fence_wait=21% stale_ops(mean=28648,max=55958) |
| x=0.3 | key-split | 2 (2) | 561185 | 568933 | 1.33 | 1.33 | - | 571724 | 1.33 | OK | hottest_shard_share=75% |
| x=0.3 | key-split | 4 (4) | 680282 | 689213 | 1.61 | 1.61 | - | 690921 | 1.61 | OK | hottest_shard_share=62% |
| x=0.3 | key-split | 8 (8) | 745531 | 755119 | 1.77 | 1.76 | - | 764386 | 1.78 | OK | hottest_shard_share=56% |
| x=0.4 | baseline actor | 1 (1) | 416071 | 425865 | 1.00 | 1.00 | 1.00 | 426845 | 1.00 | OK |  |
| x=0.4 | elastic | 2 (3) | 887951 | 944496 | 2.13 | 2.22 | 2.50 | 945818 | 2.22 | OK | route=82.8Mops/s leader_ops=23969 fence_wait=9% stale_ops(mean=10111,max=20150) |
| x=0.4 | elastic | 4 (5) | 866863 | 904365 | 2.08 | 2.12 | 2.50 | 940111 | 2.20 | OK | route=67.0Mops/s leader_ops=23969 fence_wait=8% stale_ops(mean=22044,max=44415) |
| x=0.4 | elastic | 8 (9) | 734431 | 870885 | 1.77 | 2.04 | 2.50 | 947119 | 2.22 | OK | route=64.8Mops/s leader_ops=23969 fence_wait=13% stale_ops(mean=27328,max=55749) |
| x=0.4 | key-split | 2 (2) | 534983 | 573728 | 1.29 | 1.35 | - | 567542 | 1.33 | OK | hottest_shard_share=75% |
| x=0.4 | key-split | 4 (4) | 651311 | 687639 | 1.57 | 1.61 | - | 682441 | 1.60 | OK | hottest_shard_share=63% |
| x=0.4 | key-split | 8 (8) | 723946 | 757238 | 1.74 | 1.78 | - | 757770 | 1.78 | OK | hottest_shard_share=57% |
| x=0.5 | baseline actor | 1 (1) | 368479 | 399032 | 1.00 | 1.00 | 1.00 | 386851 | 1.00 | OK |  |
| x=0.5 | elastic | 2 (3) | 658906 | 735631 | 1.79 | 1.84 | 2.01 | 705002 | 1.82 | OK | route=71.9Mops/s leader_ops=29907 fence_wait=8% stale_ops(mean=16938,max=33800) |
| x=0.5 | elastic | 4 (5) | 584905 | 652689 | 1.59 | 1.64 | 2.01 | 642060 | 1.66 | OK | route=60.7Mops/s leader_ops=29907 fence_wait=10% stale_ops(mean=25035,max=49915) |
| x=0.5 | elastic | 8 (9) | 482873 | 631622 | 1.31 | 1.58 | 2.01 | 657152 | 1.70 | OK | route=61.8Mops/s leader_ops=29907 fence_wait=10% stale_ops(mean=28538,max=56941) |
| x=0.5 | key-split | 2 (2) | 441259 | 507872 | 1.20 | 1.27 | - | 464058 | 1.20 | OK | hottest_shard_share=75% |
| x=0.5 | key-split | 4 (4) | 538913 | 612349 | 1.46 | 1.53 | - | 576872 | 1.49 | OK | hottest_shard_share=63% |
| x=0.5 | key-split | 8 (8) | 474505 | 731169 | 1.29 | 1.83 | - | 572649 | 1.48 | OK | hottest_shard_share=56% |
| x=0.6 | baseline actor | 1 (1) | 304987 | 421332 | 1.00 | 1.00 | 1.00 | 333270 | 1.00 | OK |  |
| x=0.6 | elastic | 2 (3) | 553425 | 620437 | 1.81 | 1.47 | 1.67 | 613229 | 1.84 | OK | route=58.5Mops/s leader_ops=36001 fence_wait=5% stale_ops(mean=22388,max=44991) |
| x=0.6 | elastic | 4 (5) | 540836 | 597076 | 1.77 | 1.42 | 1.67 | 584157 | 1.75 | OK | route=57.1Mops/s leader_ops=36001 fence_wait=9% stale_ops(mean=27075,max=54146) |
| x=0.6 | elastic | 8 (9) | 441730 | 561562 | 1.45 | 1.33 | 1.67 | 513464 | 1.54 | OK | route=58.0Mops/s leader_ops=36001 fence_wait=8% stale_ops(mean=29010,max=58159) |
| x=0.6 | key-split | 2 (2) | 490278 | 553872 | 1.61 | 1.31 | - | 510783 | 1.53 | OK | hottest_shard_share=75% |
| x=0.6 | key-split | 4 (4) | 590399 | 662259 | 1.94 | 1.57 | - | 616927 | 1.85 | OK | hottest_shard_share=63% |
| x=0.6 | key-split | 8 (8) | 665273 | 738776 | 2.18 | 1.75 | - | 694833 | 2.08 | OK | hottest_shard_share=56% |
| x=0.7 | baseline actor | 1 (1) | 311628 | 428343 | 1.00 | 1.00 | 1.00 | 324599 | 1.00 | OK |  |
| x=0.7 | elastic | 2 (3) | 428311 | 567383 | 1.37 | 1.32 | 1.43 | 439218 | 1.35 | OK | route=45.0Mops/s leader_ops=41943 fence_wait=6% stale_ops(mean=24365,max=49262) |
| x=0.7 | elastic | 4 (5) | 368990 | 543977 | 1.18 | 1.27 | 1.43 | 422157 | 1.30 | OK | route=41.5Mops/s leader_ops=41943 fence_wait=5% stale_ops(mean=27419,max=55581) |
| x=0.7 | elastic | 8 (9) | 366203 | 537466 | 1.18 | 1.25 | 1.43 | 406397 | 1.25 | OK | route=44.1Mops/s leader_ops=41943 fence_wait=6% stale_ops(mean=29509,max=59323) |
| x=0.7 | key-split | 2 (2) | 435243 | 500187 | 1.40 | 1.17 | - | 443099 | 1.37 | OK | hottest_shard_share=75% |
| x=0.7 | key-split | 4 (4) | 501707 | 671373 | 1.61 | 1.57 | - | 530153 | 1.63 | OK | hottest_shard_share=63% |
| x=0.7 | key-split | 8 (8) | 524837 | 755213 | 1.68 | 1.76 | - | 580179 | 1.79 | OK | hottest_shard_share=56% |
| x=0.8 | baseline actor | 1 (1) | 412448 | 431737 | 1.00 | 1.00 | 1.00 | 430978 | 1.00 | OK |  |
| x=0.8 | elastic | 2 (3) | 409640 | 501571 | 0.99 | 1.16 | 1.25 | 424589 | 0.99 | OK | route=61.4Mops/s leader_ops=48013 fence_wait=3% stale_ops(mean=26245,max=53280) |
| x=0.8 | elastic | 4 (5) | 427612 | 491234 | 1.04 | 1.14 | 1.25 | 444951 | 1.03 | OK | route=58.9Mops/s leader_ops=48013 fence_wait=3% stale_ops(mean=28126,max=57090) |
| x=0.8 | elastic | 8 (9) | 444746 | 479284 | 1.08 | 1.11 | 1.25 | 455599 | 1.06 | OK | route=63.8Mops/s leader_ops=48013 fence_wait=6% stale_ops(mean=29252,max=59522) |
| x=0.8 | key-split | 2 (2) | 515544 | 572676 | 1.25 | 1.33 | - | 519685 | 1.21 | OK | hottest_shard_share=75% |
| x=0.8 | key-split | 4 (4) | 637177 | 689845 | 1.54 | 1.60 | - | 644777 | 1.50 | OK | hottest_shard_share=62% |
| x=0.8 | key-split | 8 (8) | 748834 | 761580 | 1.82 | 1.76 | - | 766456 | 1.78 | OK | hottest_shard_share=56% |
