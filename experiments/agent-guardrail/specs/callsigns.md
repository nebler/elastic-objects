# Radio call signs

Radio amateurs pick a call sign, such as `KX7QT`. A sign has one holder at a time. A holder can give it up, and then anybody can claim it.

| operation | arguments | answer |
|---|---|---|
| `claim` | `{ sign, person }` | `{ ok: true }` if the sign is now this person's (also if it was before), `{ ok: false }` if somebody else has it |
| `release` | `{ sign, person }` | `{ ok: true }` if this person held it and gave it up, `{ ok: false }` if it was not theirs. Then nothing changes |
| `lookup` (read) | `{ sign }` | `{ person }`: the holder, or null |

Created with `{}`. A person may hold several signs.

**Must always hold**
1. A sign never has two holders: if one person was told `ok: true`, nobody else is until the first one gives it up.
2. A claim that was told `ok: true` stays until its holder releases it. A sign that was released is free.

**Also needed**
- `lookup` answers within 30 ms (median, in every region). `claim` and `release` within 1 s.
- When things are calm, a free sign can be claimed from any region.
