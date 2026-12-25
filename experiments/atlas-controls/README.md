# Two controls for the workload atlas

The atlas ([`../atlas`](../atlas/)) found 3 wins, 11 ties and 13 losses for the elastic object. This experiment asks how much of that needs merge and escrow, and how much comes from two cheaper things: a home that follows its callers, and reads served near the caller. The findings are in [`plan/atlas-controls.md`](../../plan/atlas-controls.md).

All latencies, answers and rules are **simulated**, on the runtime's virtual clock. Dollars are **modelled** with the atlas's prices. Nothing was deployed. The atlas's workloads, demand, judges, cost model and verdict rule are imported and unchanged.

## Run it

```sh
npm ci                              # also needs `npm ci` in ../../runtime
npm test                            # the controls keep the rules; controls that lie are caught
npm run bench -- auction,promo      # SYSTEMS=controls|elastic|name,... RATES=300 SEEDS=1 DRY=1 make it smaller
DEMAND=even npm run bench -- game   # or DEMAND=stays
npm run table                       # results/moves/*.jsonl -> TABLE.md; or `npm run table -- even`
npm run tune                        # the sweep behind the move rule (results/tune.txt)
npm run sensitivity                 # slower moves, a slower stream (results/sensitivity.txt)
npm run all                         # every run behind results/, one at a time
```

## The systems

| name | what it is |
|---|---|
| `tuned`, `shipped` | the elastic object with the atlas's two settings. Run again here for figures that the atlas did not keep (mean, p90, by region) |
| `mover` | one ordinary object. Its single home moves to where its callers are |
| `replicas` | one ordinary object in us-east. Each region has read copies, fed by a stream. All writes go to the writer |
| `both` | a moving writer with read copies |
| `fast ...` | the same, and the elastic object (`fast elastic`, `fast shipped`), with 0.05 ms of CPU per call in place of 1 ms: 20,000 calls a second per object |
| `parts` | an addition to the brief, for two cells at 3,000/s. The stock cut into four (item drop) or five (promo code) objects, each of them a `both` |

The code of an ordinary object is the atlas's `logic`: a plain class with no merge function and no escrow.

## What a move costs

A move copies the runtime's own leader handoff, step by step:

1. **Pre-copy** while the old home serves: 100 ms to start the new object, then 100 bytes for each write so far at 20 MB/s, a message and a commit.
2. **Pause.** New calls wait at the old home. What is in flight goes to disk.
3. **Tail.** The writes since the pre-copy travel, the new home commits them and answers. The pause is one round trip and two commits: 160 to 230 ms between us-east and asia.
4. The old home only forwards. A caller whose router does not know the new home pays the extra trip once.

The simulator charges the elastic object nothing for starting an object or for bytes, so the controls pay more per move than it does.

**State really is copied.** The new home and every read copy build their own state from the operations that they were sent. A move that forgets a write gives wrong answers.

**When to move.** The rule has the same form as the runtime's: move if the mean round trip of recent callers falls by at least 25%, at most once in 5 s. "Recent" is the last 2 s or the last 20 calls, whichever is longer. It was chosen on seeds 101 to 103, which the bench does not use, and fixed before the first bench run. The choice matters little: see `results/tune.txt`. Moving too easily shows with even demand at 10/s, where a window of 0.5 s or 10 calls makes over three moves a run.

## The read copies

- A write leaves for the copies at most 50 ms after it is on disk (the runtime's gossip interval), so a copy is at most 50 ms plus one trip behind. The worst seen is in `worstLag` in the results: 211 ms.
- An idle writer sends a sign of life each second. A copy that has heard nothing for 2 s sends its reads to the writer. So the stated bound is 2 s, and the usual lag is about 0.2 s.
- One copy per region; four at 3,000/s, as the atlas gave its standard designs.
- Reads cost 1 ms (0.05 ms for `fast`), as for the atlas's other rivals. A message of the stream costs a copy 0.05 ms, as gossip does.
- The writer's timer keeps it awake, and it is billed for the whole run.

## Limits

- **No crashes and no lost messages**, because the atlas has none. The controls have no recovery code: a home that dies during a move is not handled. The elastic object has that code.
- **The atlas's judge of the rate limit cannot see two homes at once.** Demand is 1.25 times the limit and the judge allows a full bucket on top. The other eight judges catch it.
- **Seeds.** The controls have three, except three of the leaderboard's at 3,000/s, which have one. The verdicts use the atlas's own runs of the elastic object. I repeated seed 1 of most of them for the mean and p90, and `npm run table` stops if a repeat does not match. A `?` marks a run that I did not repeat. The elastic object at 20,000/s has one seed for some workloads, and none for the leaderboard and presence.
- A read copy applies whole operations for free beyond the 0.05 ms per message. The atlas treats gossip and roll-ups the same way.

## Files

`src/controls.ts` the controls · `src/systems.ts` every system by name, and one run · `src/bench.ts`, `src/verdicts.ts` the runs and the verdicts · `src/tune.ts`, `src/sensitivity.ts` · `src/all.sh` · `tests/controls.test.ts` · `results/<demand>/*.jsonl` one line per run, `results/<demand>/TABLE.md` verdicts, reasons and numbers.
