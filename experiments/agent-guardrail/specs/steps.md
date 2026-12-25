# Step challenge

A company runs a walking challenge for one day. Each walker's phone counts steps and now and then reports the total so far today. Phones are messy: they report the same total twice, and an old report can arrive after a newer one. A walker may travel between regions.

| operation | arguments | answer |
|---|---|---|
| `report` | `{ walker, steps }`: the walker's total so far today | `{ ok: true }` |
| `standing` (read) | `{ walker }` | `{ steps }`: the highest total this walker reported, 0 if none |
| `team` (read) | `{}` | `{ steps }`: the sum of all walkers' standings |

Created with `{}`.

**Must always hold**
1. A report that was told `ok` is never lost: when things have calmed down, the walker's standing is the highest total reported.
2. An old or repeated report never changes a standing, and the team's number is exactly the sum of the standings.

**Also needed**
- `report` answers within 50 ms (median, in every region), `standing` and `team` within 30 ms.
