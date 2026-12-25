
**No mutant: must survive** (1 of 1 run, at most 60 runs each)

| Mutant | random | pct | aimed | fork |
|---|---|---|---|---|
| `none` | – | – | – | – |
| **killed** | 0 | 0 | 0 | 0 |
| **runs spent** | 60 | 60 | 60 | 60 |
| **median** | Infinity | Infinity | Infinity | Infinity |
| **sooner / later than random** |  | 0 / 0 | 0 / 0 | 0 / 0 |
| **CPU, s** | 42 | 23 | 52 | 54 |

**Sample of 30** (30 of 30 run, at most 30 runs each)

| Mutant | random | pct | aimed | fork |
|---|---|---|---|---|
| `doubt-forgotten` | 4 | 21 | – | 4 |
| `false-sold-out` | 4 | 15 | 1 | 4 |
| `late-gossip-joined` | 20 | 9 | 1 | 19 |
| `take-after-put-same-run` | 3 | 3 | 2 | 3 |
| `rename-forgotten` | 5 | 5 | 5 | 5 |
| `leader-take-not-journaled` | 3 | 16 | 5 | 3 |
| `handoff-reopens` | 1 | 4 | 1 | 1 |
| `grant-taken-back-twice` | 2 | 1 | 1 | 2 |
| `prepare-on-active` | 11 | 6 | 1 | 16 |
| `max-takes-last` | 21 | 5 | 6 | 7 |
| `destroyed-says-no` | 4 | 21 | – | 4 |
| `applied-return-not-journaled` | 5 | 30 | 5 | 5 |
| `destroy-without-leader` | 3 | 4 | 3 | 3 |
| `directory-says-no` | 4 | 21 | 4 | 4 |
| `each-shares-maps` | 2 | 2 | 2 | 2 |
| `destroy-forgets-copies` | 4 | 4 | 7 | 4 |
| `create-race` | 10 | 10 | 9 | 17 |
| `create-erases` | 1 | 1 | 1 | 1 |
| `release-after-drain` | 5 | 6 | 2 | 5 |
| `silent-leader-hides-copies` | 4 | – | 3 | 4 |
| `return-below-floor` | 5 | 20 | 5 | 5 |
| `sells-after-lease` | 5 | – | 25 | 5 |
| `silent-copy-ignored` | 13 | 26 | 1 | 9 |
| `exact-skips-pull` | 4 | 4 | 1 | 4 |
| `return-applied-twice` | 3 | 3 | 1 | 3 |
| `two-runs-of-one-key` | 8 | 2 | 6 | 7 |
| `forward-what-it-ran` | – | 6 | – | – |
| `stopped-copy-serves` | 3 | 8 | 3 | 3 |
| `lost-grant-leaks` | 3 | 4 | 1 | 3 |
| `mint-not-journaled` | 3 | 1 | 1 | 3 |
| **killed** | 29 | 28 | 27 | 29 |
| **runs spent** | 193 | 318 | 193 | 185 |
| **median** | 4 | 6 | 3 | 4 |
| **sooner / later than random** |  | 7 / 15 | 15 / 5 | 4 / 2 |
| **CPU, s** | 171 | 136 | 183 | 216 |

**Known survivors** (15 of 15 run, at most 40 runs each)

| Mutant | random | pct | aimed | fork |
|---|---|---|---|---|
| `old-grant-repeated` | – | – | – | – |
| `handoff-ignores-reset` | – | – | – | – |
| `successor-not-retired` | – | – | – | – |
| `leader-key-ignored-after-gather` | – | – | – | – |
| `nothing-held-back` | – | – | – | – |
| `reused-key-dropped-first` | – | – | – | – |
| `second-answer-wins` | – | – | – | – |
| `compact-own-slots` | – | – | – | – |
| `held-lost` | – | – | – | – |
| `merge-after-final` | – | – | 39 | – |
| `lost-grant-waits` | – | – | – | – |
| `late-repeat` | – | – | – | – |
| `outdated-read` | 15 | – | – | 30 |
| `two-gossips-at-once` | – | – | – | – |
| `init-answer-needed` | – | 7 | – | – |
| **killed** | 1 | 1 | 1 | 1 |
| **runs spent** | 575 | 567 | 599 | 590 |
| **median** | Infinity | Infinity | Infinity | Infinity |
| **sooner / later than random** |  | 1 / 1 | 1 / 1 | 0 / 1 |
| **CPU, s** | 384 | 216 | 467 | 537 |

**Blind spots** (8 of 8 run, at most 15 runs each)

| Mutant | random |
|---|---|
| `blind-cost` | – |
| `blind-local` | – |
| `blind-refuse` | 15 |
| `blind-stale` | – |
| `blind-growth` | – |
| `blind-code` | – |
| `blind-slow` | – |
| `blind-policy` | – |
| **killed** | 1 |
| **runs spent** | 120 |
| **median** | Infinity |
| **sooner / later than random** |  |
| **CPU, s** | 110 |

**Random and aimed, both campaigns** (30 mutants, at most 30 runs each)

| From seed | | random | aimed | in turn |
|---|---|---|---|---|
| 1 | killed | 29 | 27 | 29 |
| | runs spent | 193 | 193 | 188 |
| 1001 | killed | 25 | 27 | 26 |
| | runs spent | 316 | 204 | 221 |
