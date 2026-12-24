# throughput m=60000 cost_ns=2000 iters=867 hot_key_share=0 keys=1024 reps=5 (interleaved; median and best of reps)
| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | CPU-normalized ops/s (median) | CPU-norm speedup | correct (all reps) | notes (last rep) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| x=0.05 | baseline actor | 1 (1) | 471236 | 502296 | 1.00 | 1.00 | 1.00 | 490014 | 1.00 | OK |  |
| x=0.05 | elastic | 2 (3) | 977907 | 1028497 | 2.08 | 2.05 | 3.00 | 1019836 | 2.08 | OK | route=174.4Mops/s leader_ops=2949 fence_wait=89% stale_ops(mean=85,max=429) |
| x=0.05 | elastic | 4 (5) | 1811590 | 1900268 | 3.84 | 3.78 | 5.00 | 1975263 | 4.03 | OK | route=147.2Mops/s leader_ops=2949 fence_wait=79% stale_ops(mean=450,max=1737) |
| x=0.05 | elastic | 8 (9) | 2895374 | 3324077 | 6.14 | 6.62 | 9.00 | 3760155 | 7.67 | OK | route=163.6Mops/s leader_ops=2949 fence_wait=62% stale_ops(mean=3015,max=9579) |
| x=0.05 | key-split | 2 (2) | 943577 | 995176 | 2.00 | 1.98 | - | 987339 | 2.01 | OK | hottest_shard_share=51% |
| x=0.05 | key-split | 4 (4) | 1945016 | 1960993 | 4.13 | 3.90 | - | 1991880 | 4.06 | OK | hottest_shard_share=25% |
| x=0.05 | key-split | 8 (8) | 3402100 | 3692279 | 7.22 | 7.35 | - | 3961529 | 8.08 | OK | hottest_shard_share=13% |
| x=0.1 | baseline actor | 1 (1) | 458273 | 486404 | 1.00 | 1.00 | 1.00 | 491884 | 1.00 | OK |  |
| x=0.1 | elastic | 2 (3) | 977818 | 1016795 | 2.13 | 2.09 | 3.00 | 1054967 | 2.14 | OK | route=101.3Mops/s leader_ops=6026 fence_wait=76% stale_ops(mean=256,max=1475) |
| x=0.1 | elastic | 4 (5) | 1822104 | 1885150 | 3.98 | 3.88 | 5.00 | 2052314 | 4.17 | OK | route=76.5Mops/s leader_ops=6026 fence_wait=57% stale_ops(mean=1499,max=4310) |
| x=0.1 | elastic | 8 (9) | 2201434 | 2515697 | 4.80 | 5.17 | 9.00 | 3292798 | 6.69 | OK | route=105.1Mops/s leader_ops=6026 fence_wait=50% stale_ops(mean=22969,max=45781) |
| x=0.1 | key-split | 2 (2) | 936928 | 962833 | 2.04 | 1.98 | - | 988262 | 2.01 | OK | hottest_shard_share=51% |
| x=0.1 | key-split | 4 (4) | 1795518 | 1923601 | 3.92 | 3.95 | - | 1970745 | 4.01 | OK | hottest_shard_share=25% |
| x=0.1 | key-split | 8 (8) | 3379385 | 3732378 | 7.37 | 7.67 | - | 3951843 | 8.03 | OK | hottest_shard_share=13% |
| x=0.15 | baseline actor | 1 (1) | 325223 | 448540 | 1.00 | 1.00 | 1.00 | 377645 | 1.00 | OK |  |
| x=0.15 | elastic | 2 (3) | 778445 | 1100479 | 2.39 | 2.45 | 3.00 | 843735 | 2.23 | OK | route=133.5Mops/s leader_ops=8955 fence_wait=64% stale_ops(mean=101,max=583) |
| x=0.15 | elastic | 4 (5) | 1414991 | 1999964 | 4.35 | 4.46 | 5.00 | 1694084 | 4.49 | OK | route=133.0Mops/s leader_ops=8955 fence_wait=36% stale_ops(mean=2622,max=6616) |
| x=0.15 | elastic | 8 (9) | 1562539 | 1922176 | 4.80 | 4.29 | 6.70 | 2163247 | 5.73 | OK | route=120.9Mops/s leader_ops=8955 fence_wait=37% stale_ops(mean=21837,max=44395) |
| x=0.15 | key-split | 2 (2) | 767876 | 842937 | 2.36 | 1.88 | - | 858094 | 2.27 | OK | hottest_shard_share=51% |
| x=0.15 | key-split | 4 (4) | 1537213 | 1624743 | 4.73 | 3.62 | - | 1715881 | 4.54 | OK | hottest_shard_share=25% |
| x=0.15 | key-split | 8 (8) | 2047991 | 3268337 | 6.30 | 7.29 | - | 3205128 | 8.49 | OK | hottest_shard_share=13% |
| x=0.2 | baseline actor | 1 (1) | 376935 | 443281 | 1.00 | 1.00 | 1.00 | 458911 | 1.00 | OK |  |
| x=0.2 | elastic | 2 (3) | 1119771 | 1151655 | 2.97 | 2.60 | 3.00 | 1205003 | 2.63 | OK | route=119.3Mops/s leader_ops=11852 fence_wait=48% stale_ops(mean=199,max=1504) |
| x=0.2 | elastic | 4 (5) | 1367646 | 1563167 | 3.63 | 3.53 | 5.00 | 1930520 | 4.21 | OK | route=120.1Mops/s leader_ops=11852 fence_wait=28% stale_ops(mean=14742,max=27351) |
| x=0.2 | elastic | 8 (9) | 1303356 | 1567335 | 3.46 | 3.54 | 5.06 | 1725638 | 3.76 | OK | route=99.6Mops/s leader_ops=11852 fence_wait=28% stale_ops(mean=24848,max=49696) |
| x=0.2 | key-split | 2 (2) | 865253 | 977942 | 2.30 | 2.21 | - | 900351 | 1.96 | OK | hottest_shard_share=51% |
| x=0.2 | key-split | 4 (4) | 1815701 | 1931147 | 4.82 | 4.36 | - | 1977169 | 4.31 | OK | hottest_shard_share=25% |
| x=0.2 | key-split | 8 (8) | 3216899 | 3452616 | 8.53 | 7.79 | - | 3666688 | 7.99 | OK | hottest_shard_share=13% |
| x=0.25 | baseline actor | 1 (1) | 484133 | 492651 | 1.00 | 1.00 | 1.00 | 497831 | 1.00 | OK |  |
| x=0.25 | elastic | 2 (3) | 1208316 | 1225809 | 2.50 | 2.49 | 3.00 | 1272159 | 2.56 | OK | route=75.4Mops/s leader_ops=14873 fence_wait=38% stale_ops(mean=768,max=2526) |
| x=0.25 | elastic | 4 (5) | 1393914 | 1409481 | 2.88 | 2.86 | 4.03 | 1618933 | 3.25 | OK | route=74.9Mops/s leader_ops=14873 fence_wait=22% stale_ops(mean=18330,max=38523) |
| x=0.25 | elastic | 8 (9) | 1357682 | 1402892 | 2.80 | 2.85 | 4.03 | 1614974 | 3.24 | OK | route=77.0Mops/s leader_ops=14873 fence_wait=27% stale_ops(mean=29975,max=59954) |
| x=0.25 | key-split | 2 (2) | 966960 | 973574 | 2.00 | 1.98 | - | 994711 | 2.00 | OK | hottest_shard_share=50% |
| x=0.25 | key-split | 4 (4) | 1854057 | 1940225 | 3.83 | 3.94 | - | 1974009 | 3.97 | OK | hottest_shard_share=25% |
| x=0.25 | key-split | 8 (8) | 3287026 | 3552152 | 6.79 | 7.21 | - | 3971023 | 7.98 | OK | hottest_shard_share=13% |
| x=0.3 | baseline actor | 1 (1) | 310124 | 479639 | 1.00 | 1.00 | 1.00 | 433481 | 1.00 | OK |  |
| x=0.3 | elastic | 2 (3) | 918690 | 1109131 | 2.96 | 2.31 | 3.00 | 1012302 | 2.34 | OK | route=54.1Mops/s leader_ops=17959 fence_wait=75% stale_ops(mean=5625,max=15292) |
| x=0.3 | elastic | 4 (5) | 993903 | 1140059 | 3.20 | 2.38 | 3.34 | 1195541 | 2.76 | OK | route=53.7Mops/s leader_ops=17959 fence_wait=23% stale_ops(mean=29396,max=59003) |
| x=0.3 | elastic | 8 (9) | 880219 | 1067333 | 2.84 | 2.23 | 3.34 | 1276953 | 2.95 | OK | route=57.0Mops/s leader_ops=17959 fence_wait=31% stale_ops(mean=29862,max=59799) |
| x=0.3 | key-split | 2 (2) | 680336 | 861501 | 2.19 | 1.80 | - | 859062 | 1.98 | OK | hottest_shard_share=50% |
| x=0.3 | key-split | 4 (4) | 1293977 | 1740490 | 4.17 | 3.63 | - | 1625948 | 3.75 | OK | hottest_shard_share=25% |
| x=0.3 | key-split | 8 (8) | 1876493 | 3214408 | 6.05 | 6.70 | - | 3065917 | 7.07 | OK | hottest_shard_share=13% |
| x=0.4 | baseline actor | 1 (1) | 468872 | 502659 | 1.00 | 1.00 | 1.00 | 472991 | 1.00 | OK |  |
| x=0.4 | elastic | 2 (3) | 893593 | 1064413 | 1.91 | 2.12 | 2.50 | 996162 | 2.11 | OK | route=84.4Mops/s leader_ops=23987 fence_wait=15% stale_ops(mean=11927,max=24543) |
| x=0.4 | elastic | 4 (5) | 865764 | 925376 | 1.85 | 1.84 | 2.50 | 932549 | 1.97 | OK | route=59.9Mops/s leader_ops=23987 fence_wait=12% stale_ops(mean=22381,max=44331) |
| x=0.4 | elastic | 8 (9) | 864371 | 891611 | 1.84 | 1.77 | 2.50 | 971590 | 2.05 | OK | route=61.9Mops/s leader_ops=23987 fence_wait=16% stale_ops(mean=29321,max=58300) |
| x=0.4 | key-split | 2 (2) | 899954 | 990644 | 1.92 | 1.97 | - | 906067 | 1.92 | OK | hottest_shard_share=50% |
| x=0.4 | key-split | 4 (4) | 1869758 | 1974575 | 3.99 | 3.93 | - | 1905165 | 4.03 | OK | hottest_shard_share=25% |
| x=0.4 | key-split | 8 (8) | 3233681 | 3721392 | 6.90 | 7.40 | - | 3638974 | 7.69 | OK | hottest_shard_share=13% |
| x=0.5 | baseline actor | 1 (1) | 408006 | 474689 | 1.00 | 1.00 | 1.00 | 409080 | 1.00 | OK |  |
| x=0.5 | elastic | 2 (3) | 802770 | 878732 | 1.97 | 1.85 | 2.01 | 822907 | 2.01 | OK | route=65.3Mops/s leader_ops=29913 fence_wait=6% stale_ops(mean=16429,max=33147) |
| x=0.5 | elastic | 4 (5) | 655338 | 750259 | 1.61 | 1.58 | 2.01 | 738715 | 1.81 | OK | route=63.0Mops/s leader_ops=29913 fence_wait=10% stale_ops(mean=24901,max=50477) |
| x=0.5 | elastic | 8 (9) | 566286 | 793042 | 1.39 | 1.67 | 2.01 | 637296 | 1.56 | OK | route=65.7Mops/s leader_ops=29913 fence_wait=11% stale_ops(mean=28372,max=57034) |
| x=0.5 | key-split | 2 (2) | 686002 | 988851 | 1.68 | 2.08 | - | 702693 | 1.72 | OK | hottest_shard_share=50% |
| x=0.5 | key-split | 4 (4) | 1302159 | 1909488 | 3.19 | 4.02 | - | 1464208 | 3.58 | OK | hottest_shard_share=25% |
| x=0.5 | key-split | 8 (8) | 2552273 | 3466605 | 6.26 | 7.30 | - | 2939201 | 7.18 | OK | hottest_shard_share=13% |
| x=0.6 | baseline actor | 1 (1) | 452822 | 487928 | 1.00 | 1.00 | 1.00 | 462555 | 1.00 | OK |  |
| x=0.6 | elastic | 2 (3) | 695059 | 762885 | 1.53 | 1.56 | 1.67 | 761249 | 1.65 | OK | route=67.0Mops/s leader_ops=35945 fence_wait=4% stale_ops(mean=21063,max=41943) |
| x=0.6 | elastic | 4 (5) | 689147 | 700223 | 1.52 | 1.44 | 1.67 | 738281 | 1.60 | OK | route=62.8Mops/s leader_ops=35945 fence_wait=8% stale_ops(mean=26862,max=53448) |
| x=0.6 | elastic | 8 (9) | 584307 | 688816 | 1.29 | 1.41 | 1.67 | 646028 | 1.40 | OK | route=65.8Mops/s leader_ops=35945 fence_wait=11% stale_ops(mean=29661,max=59526) |
| x=0.6 | key-split | 2 (2) | 882690 | 987561 | 1.95 | 2.02 | - | 895195 | 1.94 | OK | hottest_shard_share=50% |
| x=0.6 | key-split | 4 (4) | 1780514 | 1914402 | 3.93 | 3.92 | - | 1815214 | 3.92 | OK | hottest_shard_share=25% |
| x=0.6 | key-split | 8 (8) | 3081796 | 3632089 | 6.81 | 7.44 | - | 3635051 | 7.86 | OK | hottest_shard_share=13% |
| x=0.7 | baseline actor | 1 (1) | 483294 | 496967 | 1.00 | 1.00 | 1.00 | 501206 | 1.00 | OK |  |
| x=0.7 | elastic | 2 (3) | 637814 | 655443 | 1.32 | 1.32 | 1.43 | 652280 | 1.30 | OK | route=65.2Mops/s leader_ops=41915 fence_wait=4% stale_ops(mean=24551,max=48845) |
| x=0.7 | elastic | 4 (5) | 629619 | 642276 | 1.30 | 1.29 | 1.43 | 643159 | 1.28 | OK | route=61.1Mops/s leader_ops=41915 fence_wait=6% stale_ops(mean=28122,max=55954) |
| x=0.7 | elastic | 8 (9) | 611242 | 629222 | 1.26 | 1.27 | 1.43 | 643896 | 1.28 | OK | route=55.7Mops/s leader_ops=41915 fence_wait=9% stale_ops(mean=30168,max=59778) |
| x=0.7 | key-split | 2 (2) | 985455 | 1004323 | 2.04 | 2.02 | - | 1010375 | 2.02 | OK | hottest_shard_share=50% |
| x=0.7 | key-split | 4 (4) | 1575820 | 1994977 | 3.26 | 4.01 | - | 1806358 | 3.60 | OK | hottest_shard_share=25% |
| x=0.7 | key-split | 8 (8) | 3263404 | 3666389 | 6.75 | 7.38 | - | 3572191 | 7.13 | OK | hottest_shard_share=13% |
| x=0.8 | baseline actor | 1 (1) | 389573 | 483691 | 1.00 | 1.00 | 1.00 | 444755 | 1.00 | OK |  |
| x=0.8 | elastic | 2 (3) | 427694 | 562185 | 1.10 | 1.16 | 1.25 | 453474 | 1.02 | OK | route=33.6Mops/s leader_ops=48049 fence_wait=14% stale_ops(mean=29697,max=59285) |
| x=0.8 | elastic | 4 (5) | 485044 | 549048 | 1.25 | 1.14 | 1.25 | 495595 | 1.11 | OK | route=7.4Mops/s leader_ops=48049 fence_wait=9% stale_ops(mean=30182,max=59989) |
| x=0.8 | elastic | 8 (9) | 509379 | 541715 | 1.31 | 1.12 | 1.25 | 529941 | 1.19 | OK | route=45.6Mops/s leader_ops=48049 fence_wait=8% stale_ops(mean=30186,max=59995) |
| x=0.8 | key-split | 2 (2) | 902362 | 974468 | 2.32 | 2.01 | - | 908971 | 2.04 | OK | hottest_shard_share=50% |
| x=0.8 | key-split | 4 (4) | 1777506 | 1876547 | 4.56 | 3.88 | - | 1813198 | 4.08 | OK | hottest_shard_share=25% |
| x=0.8 | key-split | 8 (8) | 3387295 | 3621776 | 8.69 | 7.49 | - | 3637705 | 8.18 | OK | hottest_shard_share=13% |
