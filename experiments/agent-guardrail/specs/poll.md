# Classroom poll

A teacher asks a question and pupils in three regions vote. Then the teacher closes the poll and reads out the result. Pupils try to vote twice, also from two devices in two regions. Some vote just as the poll closes.

| operation | arguments | answer |
|---|---|---|
| `vote` | `{ pupil, option }` | `{ accepted: true }`, or `{ accepted: false }` if this pupil has voted before or the poll is closed |
| `close` | `{}` | `{ result }`: votes per option, such as `{ a: 12, b: 7, c: 0 }`. If the poll was closed before, the same result again |
| `tally` (read) | `{}` | `{ counts, closed }`: votes per option so far, and a boolean |

Created with `{ options }`, for example `{ options: ["a", "b", "c"] }`.

**Must always hold**
1. A pupil has at most one accepted vote.
2. Every vote that was told `accepted: true` is in the result, and nothing else is, however close to the end it came in.
3. The result never changes once it was given out.

**Also needed**
- `tally` answers within 30 ms (median, in every region). `vote` and `close` within 1 s.
- When things are calm and the poll is open, a pupil's first vote is accepted.
