# Tip jar

A streamer has a tip jar. Viewers in three regions drop in small tips, many at a time. Now and then the streamer presses "pay out", sometimes twice in a hurry, and everything in the jar goes to the bank.

| operation | arguments | answer |
|---|---|---|
| `tip` | `{ cents }` (a whole number, 1 to 500) | `{ ok: true }` |
| `payout` | `{}` | `{ cents }`: what was sent to the bank by this call, perhaps 0 |
| `jar` (read) | `{}` | `{ cents }`: what is in the jar |

Created with `{}`.

**Must always hold**
1. The bank never gets money that nobody tipped: a cent is paid out once.
2. A tip that was told `ok` is never lost: when things have calmed down, all payouts together plus the jar are exactly all tips.

**Also needed**
- `tip` answers within 50 ms (median, in every region), `jar` within 30 ms, `payout` within 1.5 s.
- A payout may miss tips of the last five seconds. They stay in the jar.
