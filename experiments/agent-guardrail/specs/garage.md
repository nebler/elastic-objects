# Parking garage

A garage has a fixed number of spaces and entrances run by three regional offices. A car that enters gets a pass. The pass opens the exit once. People do try to use a pass twice, sometimes at two exits at the same moment, and sometimes they make one up.

| operation | arguments | answer |
|---|---|---|
| `enter` | `{ plate }` | `{ ok: true, pass }` with `pass` a string, or `{ ok: false }` if the garage is full |
| `leave` | `{ pass }` | `{ ok: true }`: the gate opens and the space is free again. `{ ok: false }` if this pass was never given out or has been used |
| `free` (read) | `{}` | `{ spaces }`: free spaces |

Created with `{ spaces }`, for example `{ spaces: 60 }`.

**Must always hold**
1. There are never more cars inside than there are spaces.
2. Every car has its own pass, and a pass opens the gate for one `leave` call only.
3. A car with a good, unused pass always gets out, at any exit, also right after it came in.
4. When things have calmed down, `free` is exactly the spaces minus the cars inside.

**Also needed**
- `enter` answers within 50 ms (median, in every region) while there are plenty of free spaces. `free` within 30 ms. `leave` within 1.5 s.
- Do not turn cars away while there is plenty of room. When things are calm, every free space can be used from any region.
