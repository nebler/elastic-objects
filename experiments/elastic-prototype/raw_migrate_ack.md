 1:52  up 1 day, 11:17, 2 users, load averages: 20.00 26.92 20.35
# migration: pause = source stops -> destination resumes (same process, threads, mpsc)
# 'net est' adds bytes*8/10Gbps for the bytes shipped during the pause (estimate, not measured)
| state | method | bytes in pause | ser us | deser us | pause us (measured) | pause + net est us | precopy bytes (background) | fork clone us | correct |
|---|---|---|---|---|---|---|---|---|---|
| 8 KiB | stop-and-copy | 178225 | 60.3 | 94.7 | 167.3 | 309.9 | 0 | 20.0 | OK |
| 8 KiB | pre-copy | 182189 | 68.1 | 70.7 | 147.1 | 292.8 | 8225 | 0.3 | OK |
| 128 KiB | stop-and-copy | 301105 | 57.6 | 146.9 | 214.5 | 455.3 | 0 | 4.9 | OK |
| 128 KiB | pre-copy | 222449 | 83.9 | 63.4 | 155.4 | 333.3 | 131105 | 4.7 | OK |
| 1024 KiB | stop-and-copy | 1218609 | 206.2 | 282.3 | 498.9 | 1473.8 | 0 | 53.8 | OK |
| 1024 KiB | pre-copy | 229685 | 101.0 | 61.8 | 181.8 | 365.5 | 1048609 | 33.1 | OK |
| 8192 KiB | stop-and-copy | 8558641 | 1417.0 | 1404.8 | 2842.0 | 9689.0 | 0 | 1286.6 | OK |
| 8192 KiB | pre-copy | 230717 | 95.5 | 67.7 | 173.8 | 358.3 | 8388641 | 247.6 | OK |
| 32768 KiB | stop-and-copy | 33724465 | 4529.3 | 5743.8 | 10292.9 | 37272.5 | 0 | 5614.8 | OK |
| 32768 KiB | pre-copy | 230813 | 1704.5 | 372.6 | 2092.6 | 2277.3 | 33554465 | 1609.6 | OK |
| 262144 KiB | stop-and-copy | 268605489 | 56451.5 | 50982.4 | 107456.2 | 322340.6 | 0 | 78804.7 | OK |
| 262144 KiB | pre-copy | 230849 | 189.9 | 470.0 | 3059.0 | 3243.7 | 268435489 | 16951.2 | OK |
