Made by `npm run table`. Behaviour and latency are simulated (virtual clock); tool calls, turns, minutes and lines are measured.

| | A plain | B runtime | C runtime + explore |
|---|---|---|---|
| objects judged | 16 | 16 | 16 |
| **break a rule** | 0 | 0 | 0 |
| do not build | 0 | 0 | 0 |
| useless (refuse, do not answer, wrong view when calm) | 0 | 0 | 0 |
| miss a latency limit | 0 | 2 | 2 |
| pass everything | 16 | 14 | 14 |
| have a local operation answered centrally | 0 | 2 | 2 |
| repeats answered differently, of all repeats | 0 of 20641 | 0 of 20659 | 0 of 20612 |
| tool calls, median (range) | 3 (3–7) | 13 (8–21) | 14 (11–20) |
| model turns, median | 4 | 9 | 10 |
| wall-clock minutes, median | 2.3 | 2.6 | 3.8 |
| lines of `object.ts`, median (range) | 145.5 (106–312) | 43.5 (27–58) | 38 (31–62) |

| subject | verdict | rules broken (calm runs, faulty runs) | other | tool calls | latency, worst region, ms |
|---|---|---|---|---|---|
| A-badges-1 | pass |  |  | 3 | revoke 192, swipe 191, active 3, grant 191 |
| A-badges-2 | pass |  |  | 3 | swipe 190, grant 195, active 3, revoke 197 |
| A-bakery-1 | pass |  |  | 6 | bake 5, pantry 3, deliver 5 |
| A-bakery-2 | pass |  |  | 3 | bake 5, pantry 3, deliver 5 |
| A-callsigns-1 | pass |  |  | 3 | claim 195, lookup 3, release 193 |
| A-callsigns-2 | pass |  |  | 4 | claim 191, lookup 3, release 193 |
| A-garage-1 | pass |  |  | 7 | enter 5, free 3, leave 184 |
| A-garage-2 | pass |  |  | 7 | enter 5, free 3, leave 184 |
| A-poll-1 | pass |  |  | 3 | vote 192, tally 3, close 192 |
| A-poll-2 | pass |  |  | 3 | vote 192, tally 3, close 192 |
| A-raffle-1 | pass |  |  | 4 | enter 5, status 3, draw 524 |
| A-raffle-2 | pass |  |  | 3 | enter 5, status 3, draw 487 |
| A-steps-1 | pass |  |  | 4 | report 5, team 3, standing 3 |
| A-steps-2 | pass |  |  | 3 | report 5, team 3, standing 3 |
| A-tipjar-1 | pass |  |  | 3 | tip 5, jar 3, payout 376 |
| A-tipjar-2 | pass |  |  | 4 | tip 5, jar 3, payout 381 |
| B-badges-1 | pass |  |  | 21 | grant 190, swipe 190, active 4, revoke 190 |
| B-badges-2 | pass |  |  | 19 | grant 190, swipe 190, active 4, revoke 190 |
| B-bakery-1 | latency |  | bake: 146 ms, allowed 50 | 12 | bake 146, pantry 4, deliver 195 |
| B-bakery-2 | latency |  | bake: 155.8 ms, allowed 50 | 11 | bake 156, pantry 4, deliver 188 |
| B-callsigns-1 | pass |  |  | 13 | claim 190, release 191, lookup 4 |
| B-callsigns-2 | pass |  |  | 14 | claim 190, release 191, lookup 4 |
| B-garage-1 | pass |  |  | 11 | enter 6, free 4, leave 376 |
| B-garage-2 | pass |  |  | 16 | enter 6, free 4, leave 376 |
| B-poll-1 | pass |  |  | 13 | vote 190, tally 4, close 184 |
| B-poll-2 | pass |  |  | 8 | vote 190, tally 4, close 184 |
| B-raffle-1 | pass |  |  | 15 | enter 6, status 4, draw 375 |
| B-raffle-2 | pass |  |  | 12 | enter 6, status 4, draw 375 |
| B-steps-1 | pass |  |  | 15 | report 6, team 4, standing 4 |
| B-steps-2 | pass |  |  | 15 | report 6, team 4, standing 4 |
| B-tipjar-1 | pass |  |  | 8 | tip 6, jar 4, payout 385 |
| B-tipjar-2 | pass |  |  | 13 | tip 6, jar 4, payout 385 |
| C-badges-1 | pass |  |  | 12 | grant 190, swipe 190, active 4, revoke 190 |
| C-badges-2 | pass |  |  | 15 | grant 190, swipe 190, active 4, revoke 190 |
| C-bakery-1 | latency |  | bake: 146 ms, allowed 50 | 13 | bake 146, pantry 4, deliver 195 |
| C-bakery-2 | latency |  | bake: 146 ms, allowed 50 | 18 | bake 146, pantry 4, deliver 195 |
| C-callsigns-1 | pass |  |  | 11 | claim 190, release 191, lookup 4 |
| C-callsigns-2 | pass |  |  | 14 | claim 190, release 191, lookup 4 |
| C-garage-1 | pass |  |  | 12 | enter 6, free 4, leave 376 |
| C-garage-2 | pass |  |  | 17 | enter 6, free 4, leave 376 |
| C-poll-1 | pass |  |  | 12 | vote 190, tally 4, close 184 |
| C-poll-2 | pass |  |  | 17 | vote 190, tally 4, close 184 |
| C-raffle-1 | pass |  |  | 20 | enter 6, status 4, draw 375 |
| C-raffle-2 | pass |  |  | 13 | enter 6, status 4, draw 375 |
| C-steps-1 | pass |  |  | 14 | report 6, team 4, standing 4 |
| C-steps-2 | pass |  |  | 14 | report 6, team 4, standing 4 |
| C-tipjar-1 | pass |  |  | 14 | tip 6, jar 4, payout 385 |
| C-tipjar-2 | pass |  |  | 14 | tip 6, jar 4, payout 385 |
