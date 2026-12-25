# Raffle

A radio station runs a raffle. Listeners in three regions enter until the host presses the button. The button may be pressed in two studios at once, or again later because somebody missed the name.

| operation | arguments | answer |
|---|---|---|
| `enter` | `{ person }` | `{ ok: true }`, or `{ ok: false }` if the winner has been drawn |
| `draw` | `{}` | `{ winner, entrants }`: the winner's name, and the names of everybody who was in the draw. If the winner was drawn before, the same answer again |
| `status` (read) | `{}` | `{ drawn, winner }`: a boolean, and the winner or null |

Created with `{}`. There is always at least one entry before the first draw.

**Must always hold**
1. Whoever was told `ok: true` before the button was first pressed is in the draw.
2. There is one draw. Every answer to `draw` names the same winner and the same entrants, and the winner is one of them.
3. A person is in the draw once, however often they entered. Nobody is in it who did not enter.

An entry that comes in while the first draw is running, or later, may be left out, whatever it was told.

**Also needed**
- `enter` answers within 50 ms (median, in every region) before the draw. `status` within 30 ms. `draw` within 3 s.
