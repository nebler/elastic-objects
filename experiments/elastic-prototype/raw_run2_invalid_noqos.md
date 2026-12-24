# throughput m=200000 cost_ns=2000 iters=871 hot_key_share=0.5 keys=1024
| mix R/M/X | system | N | ops/s | speedup | correctness | notes |
|---|---|---|---|---|---|---|
| 90/9/1 | baseline actor | 1 | 93367 | 1.00 | OK mismatches=0 | |
| 90/9/1 | elastic | 1 | 166180 | 1.78 | OK mismatches=0 reads=179793 read_staleness_ops(mean=763,max=6630) | route=84.7Mops/s leader_ops=2186 fence_wait=92% |
| 90/9/1 | elastic | 2 | 391059 | 4.19 | OK mismatches=0 reads=179793 read_staleness_ops(mean=4331,max=22853) | route=60.0Mops/s leader_ops=2186 fence_wait=80% |
| 90/9/1 | elastic | 4 | 697233 | 7.47 | OK mismatches=0 reads=179793 read_staleness_ops(mean=20110,max=83322) | route=86.4Mops/s leader_ops=2186 fence_wait=70% |
| 90/9/1 | elastic | 8 | 2028167 | 21.72 | OK mismatches=0 reads=179793 read_staleness_ops(mean=62795,max=145181) | route=7.7Mops/s leader_ops=2186 fence_wait=37% |
| 90/9/1 | elastic | 10 | 2768530 | 29.65 | OK mismatches=0 reads=179793 read_staleness_ops(mean=97352,max=198358) | route=105.5Mops/s leader_ops=2186 fence_wait=89% |
| 90/9/1 | key-split | 1 | 253014 | 2.71 | OK mismatches=0 | hottest_shard_share=100% |
| 90/9/1 | key-split | 2 | 282106 | 3.02 | OK mismatches=0 | hottest_shard_share=75% |
| 90/9/1 | key-split | 4 | 358267 | 3.84 | OK mismatches=0 | hottest_shard_share=62% |
| 90/9/1 | key-split | 8 | 207848 | 2.23 | OK mismatches=0 | hottest_shard_share=56% |
| 90/9/1 | key-split | 10 | 282076 | 3.02 | OK mismatches=0 | hottest_shard_share=55% |
| 50/40/10 | baseline actor | 1 | 158688 | 1.00 | OK mismatches=0 | |
| 50/40/10 | elastic | 1 | 178697 | 1.13 | OK mismatches=0 reads=99948 read_staleness_ops(mean=926,max=10783) | route=54.1Mops/s leader_ops=20053 fence_wait=76% |
| 50/40/10 | elastic | 2 | 344715 | 2.17 | OK mismatches=0 reads=99948 read_staleness_ops(mean=4151,max=16691) | route=92.1Mops/s leader_ops=20053 fence_wait=74% |
| 50/40/10 | elastic | 4 | 792360 | 4.99 | OK mismatches=0 reads=99948 read_staleness_ops(mean=58494,max=119509) | route=14.1Mops/s leader_ops=20053 fence_wait=46% |
| 50/40/10 | elastic | 8 | 832799 | 5.25 | OK mismatches=0 reads=99948 read_staleness_ops(mean=97044,max=195144) | route=75.0Mops/s leader_ops=20053 fence_wait=30% |
| 50/40/10 | elastic | 10 | 901214 | 5.68 | OK mismatches=0 reads=99948 read_staleness_ops(mean=99001,max=199227) | route=28.0Mops/s leader_ops=20053 fence_wait=35% |
| 50/40/10 | key-split | 1 | 114101 | 0.72 | OK mismatches=0 | hottest_shard_share=100% |
| 50/40/10 | key-split | 2 | 152192 | 0.96 | OK mismatches=0 | hottest_shard_share=75% |
| 50/40/10 | key-split | 4 | 198376 | 1.25 | OK mismatches=0 | hottest_shard_share=62% |
| 50/40/10 | key-split | 8 | 251954 | 1.59 | OK mismatches=0 | hottest_shard_share=56% |
| 50/40/10 | key-split | 10 | 271113 | 1.71 | OK mismatches=0 | hottest_shard_share=55% |
| 10/85/5 | baseline actor | 1 | 125712 | 1.00 | OK mismatches=0 | |
| 10/85/5 | elastic | 1 | 69015 | 0.55 | OK mismatches=0 reads=20003 read_staleness_ops(mean=3935,max=25046) | route=118.9Mops/s leader_ops=9921 fence_wait=78% |
| 10/85/5 | elastic | 2 | 88560 | 0.70 | OK mismatches=0 reads=20003 read_staleness_ops(mean=12165,max=34672) | route=109.3Mops/s leader_ops=9921 fence_wait=76% |
| 10/85/5 | elastic | 4 | 227098 | 1.81 | OK mismatches=0 reads=20003 read_staleness_ops(mean=17668,max=74069) | route=57.6Mops/s leader_ops=9921 fence_wait=63% |
| 10/85/5 | elastic | 8 | 676183 | 5.38 | OK mismatches=0 reads=20003 read_staleness_ops(mean=70984,max=162754) | route=7.0Mops/s leader_ops=9921 fence_wait=57% |
| 10/85/5 | elastic | 10 | 539968 | 4.30 | OK mismatches=0 reads=20003 read_staleness_ops(mean=91538,max=192183) | route=67.2Mops/s leader_ops=9921 fence_wait=42% |
| 10/85/5 | key-split | 1 | 67133 | 0.53 | OK mismatches=0 | hottest_shard_share=100% |
| 10/85/5 | key-split | 2 | 64301 | 0.51 | OK mismatches=0 | hottest_shard_share=75% |
| 10/85/5 | key-split | 4 | 96506 | 0.77 | OK mismatches=0 | hottest_shard_share=62% |
| 10/85/5 | key-split | 8 | 161784 | 1.29 | OK mismatches=0 | hottest_shard_share=56% |
| 10/85/5 | key-split | 10 | 240288 | 1.91 | OK mismatches=0 | hottest_shard_share=55% |
| 30/40/30 | baseline actor | 1 | 113215 | 1.00 | OK mismatches=0 | |
| 30/40/30 | elastic | 1 | 172721 | 1.53 | OK mismatches=0 reads=59687 read_staleness_ops(mean=6789,max=26658) | route=10.8Mops/s leader_ops=59966 fence_wait=52% |
| 30/40/30 | elastic | 2 | 336944 | 2.98 | OK mismatches=0 reads=59687 read_staleness_ops(mean=46045,max=88541) | route=58.9Mops/s leader_ops=59966 fence_wait=19% |
| 30/40/30 | elastic | 4 | 438964 | 3.88 | OK mismatches=0 reads=59687 read_staleness_ops(mean=97545,max=195546) | route=23.9Mops/s leader_ops=59966 fence_wait=30% |
| 30/40/30 | elastic | 8 | 311785 | 2.75 | OK mismatches=0 reads=59687 read_staleness_ops(mean=99725,max=199898) | route=3.9Mops/s leader_ops=59966 fence_wait=22% |
| 30/40/30 | elastic | 10 | 330737 | 2.92 | OK mismatches=0 reads=59687 read_staleness_ops(mean=98774,max=198384) | route=29.7Mops/s leader_ops=59966 fence_wait=14% |
| 30/40/30 | key-split | 1 | 118062 | 1.04 | OK mismatches=0 | hottest_shard_share=100% |
| 30/40/30 | key-split | 2 | 212087 | 1.87 | OK mismatches=0 | hottest_shard_share=75% |
| 30/40/30 | key-split | 4 | 176942 | 1.56 | OK mismatches=0 | hottest_shard_share=63% |
| 30/40/30 | key-split | 8 | 315554 | 2.79 | OK mismatches=0 | hottest_shard_share=56% |
| 30/40/30 | key-split | 10 | 397306 | 3.51 | OK mismatches=0 | hottest_shard_share=55% |
| 10/10/80 | baseline actor | 1 | 127692 | 1.00 | OK mismatches=0 | |
| 10/10/80 | elastic | 1 | 185600 | 1.45 | OK mismatches=0 reads=20003 read_staleness_ops(mean=96201,max=188491) | route=31.4Mops/s leader_ops=159919 fence_wait=8% |
| 10/10/80 | elastic | 2 | 164013 | 1.28 | OK mismatches=0 reads=20003 read_staleness_ops(mean=98963,max=198784) | route=9.5Mops/s leader_ops=159919 fence_wait=10% |
| 10/10/80 | elastic | 4 | 186622 | 1.46 | OK mismatches=0 reads=20003 read_staleness_ops(mean=99753,max=199908) | route=26.9Mops/s leader_ops=159919 fence_wait=4% |
| 10/10/80 | elastic | 8 | 211483 | 1.66 | OK mismatches=0 reads=20003 read_staleness_ops(mean=99789,max=199978) | route=16.8Mops/s leader_ops=159919 fence_wait=13% |
| 10/10/80 | elastic | 10 | 364795 | 2.86 | OK mismatches=0 reads=20003 read_staleness_ops(mean=99738,max=199911) | route=32.5Mops/s leader_ops=159919 fence_wait=7% |
| 10/10/80 | key-split | 1 | 297407 | 2.33 | OK mismatches=0 | hottest_shard_share=100% |
| 10/10/80 | key-split | 2 | 338530 | 2.65 | OK mismatches=0 | hottest_shard_share=75% |
| 10/10/80 | key-split | 4 | 388363 | 3.04 | OK mismatches=0 | hottest_shard_share=62% |
| 10/10/80 | key-split | 8 | 458924 | 3.59 | OK mismatches=0 | hottest_shard_share=56% |
| 10/10/80 | key-split | 10 | 469753 | 3.68 | OK mismatches=0 | hottest_shard_share=55% |
