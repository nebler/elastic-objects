 1:51  up 1 day, 11:16, 2 users, load averages: 19.68 27.53 20.32
# migration: pause = source stops -> destination resumes (same process, threads, mpsc)
# 'net est' adds bytes*8/10Gbps for the bytes shipped during the pause (estimate, not measured)
| state | method | bytes in pause | ser us | deser us | pause us (measured) | pause + net est us | precopy bytes (background) | fork clone us | correct |
|---|---|---|---|---|---|---|---|---|---|
| 8 KiB | stop-and-copy | 178225 | 42.4 | 70.0 | 121.8 | 264.4 | 0 | 0.3 | OK |
| 8 KiB | pre-copy | 182189 | 28.6 | 54.0 | 86.4 | 232.1 | 8225 | 2.0 | OK |
| 128 KiB | stop-and-copy | 301105 | 27.9 | 51.4 | 85.1 | 326.0 | 0 | 2.9 | OK |
| 128 KiB | pre-copy | 222449 | 35.4 | 49.3 | 91.8 | 269.7 | 131105 | 3.2 | OK |
| 1024 KiB | stop-and-copy | 1218609 | 111.8 | 195.7 | 326.0 | 1300.9 | 0 | 43.5 | OK |
| 1024 KiB | pre-copy | 229685 | 48.7 | 47.7 | 107.7 | 291.5 | 1048609 | 34.2 | OK |
| 8192 KiB | stop-and-copy | 8558641 | 696.2 | 782.9 | 1491.5 | 8338.4 | 0 | 669.4 | OK |
| 8192 KiB | pre-copy | 230717 | 32.9 | 39.6 | 280.3 | 464.9 | 8388641 | 157.2 | OK |
| 32768 KiB | stop-and-copy | 33724465 | 2631.4 | 4195.8 | 6844.6 | 33824.2 | 0 | 2808.4 | OK |
| 32768 KiB | pre-copy | 230813 | 39.6 | 46.0 | 828.5 | 1013.2 | 33554465 | 1243.3 | OK |
| 262144 KiB | stop-and-copy | 268605489 | 26057.8 | 38961.7 | 65039.5 | 279923.9 | 0 | 28305.3 | OK |
| 262144 KiB | pre-copy | 230849 | 102.5 | 69.5 | 19958.1 | 20142.8 | 268435489 | 8359.0 | OK |
