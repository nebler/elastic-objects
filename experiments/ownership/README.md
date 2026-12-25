# Partitioned ownership: seats, not tickets

Can an elastic object sell things that are not interchangeable? This is a prototype of a `slots()` field. Each copy owns blocks of seats and decides alone about them. The findings are in [`plan/ownership.md`](../../plan/ownership.md). All tables are in [`results/tables.md`](results/tables.md).

Everything here is **simulated**: the runtime's real leader, copy, router envelope and journal, unmodified, on its virtual clock. Latency is injected, CPU is modelled (1 ms per call) and a disk write takes 2 ms. Dollars are **modelled** from list prices. Nothing was deployed.

## Run it

```sh
cd experiments/ownership && npm ci     # ../../runtime needs no install for this
npm run typecheck
npm test                               # about 25 s; SEEDS=60 runs more
npx tsx src/chaos-run.ts '{"n":20,"from":2001,"loss":0.05,"dup":0.05,"crashEveryMs":700,"cut":true,"moveLeader":true,"skewMs":150,"spans":true}'
SEEDS=2 npx tsx src/bench.ts rate      # one suite; 20 to 90 s per line on a busy laptop
npm run rows                           # rows of a table
npx tsx src/report.ts                  # the tables
```

## Files

| File | What |
|---|---|
| `src/slots.ts` | The field: state, join, and the methods `hold`, `holdSeats`, `pay`, `cancel`, `give`, `yield`, `absorb`. It is an `ElasticDef`, so the runtime runs it as it is |
| `src/systems.ts` | The compared systems. `Owned` finds the owner and fetches blocks; `Fixed` is one object, one per section, or one per region |
| `src/model.ts` | The sequential venue, and the check of every answer against it |
| `src/buyers.ts` | The buyers, and the judge of "none left" |
| `src/scenario.ts`, `src/bench.ts`, `src/report.ts` | One run, the suites, the tables |
| `src/rows.ts` | The same field with one row per block, under five rules for moving a row |
| `tests/chaos.ts` | One random run with faults |
| `tests/faults.test.ts` | Five mixes of faults, and seven planted mistakes that must be noticed |
| `tests/transfer.test.ts` | One transfer with a loss or a crash at each step; a group across two owners; an owner that is cut off; the judge |

## How a transfer works

`rows[block] = { o: [epoch, owner], s: { seat: [rev, status, hold, until] }, d: ended holds }`

The owner writes `[epoch + 1, new owner]` and decides nothing more about the block. Its answer carries the whole block, and the new owner joins it. The same write also travels by gossip. So a lost answer delays the block, a repeated answer changes nothing, and there is never anything to put back.

## What is checked

The state keeps every decision and every transfer (tests only). The checker replays them, seat by seat, on the sequential venue:

- a hold needs a free seat, and a payment needs that same hold, still running;
- a hold ends once, and not before its time;
- each decision was made by the owner of that epoch, and each transfer by the owner before;
- each answer matches a decision made between question and answer. "Taken" must have been true in that interval. "Expired" is final;
- at the end all nodes agree, and every seat that is left can be sold exactly once.

The first three are also checked on random nodes during the run.

**Runs.** 320 seeds, about 1,900 crashes, 52,000 transfers and 51,000 duplicated messages: no seat sold twice and none lost (`results/faults.txt`). The checker notices all seven planted mistakes.

**What went wrong on the way.**

- A real defect of the first design. An old "hold" message arrived after its hold had ended and started it again. A buyer who had been told "expired" could then pay. Blocks now remember ended holds for 20 s and take that list along. The planted mistake `hold-twice` is the old behaviour.
- Seeds 3014, 3024, 3037 and 3050 left seats that nobody could sell. The cause was the harness: its stand-in for a missing runtime hook hung after a leader crash. The same 60 seeds pass since.

## Limits of the comparison

- The code that fetches blocks runs beside the router, not inside the copy. In the runtime the copy would do it, as it borrows units.
- Most suites ran with one seed; `rate` and `none` with two, `groups` with three.
- A copy receives every seat change of the venue. The model charges for the message, not for its size. This favours ownership.
- `Fixed` asks its objects one after the other. Asking all at once would shorten its answers "none left" and raise its load.
- Holds last 8 s and checkouts 1 to 6 s, to keep runs short. Real ones take minutes.
- Buyers, tastes, group sizes and the latencies of the sixth region are my assumptions. There is no trace of a real sale here.
- The map that buyers look at is one second old and free, for every system.
