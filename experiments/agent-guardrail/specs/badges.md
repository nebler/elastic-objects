# Door badges

An office with doors in three regions uses badges. Security grants and revokes them. When a badge is reported stolen, security revokes it and then tells the owner: "it no longer opens any door".

| operation | arguments | answer |
|---|---|---|
| `grant` | `{ badge }` | `{ ok: true }`: the badge opens doors (also if it did before) |
| `revoke` | `{ badge }` | `{ ok: true }`: the badge opens no door (also if it did not before) |
| `swipe` (read) | `{ badge }` | `{ open }`: whether the door opens |
| `active` (read) | `{}` | `{ badges }`: the badges that open doors, for a wall display |

Created with `{}`.

**Must always hold**
1. After `revoke` has answered, the badge opens no door anywhere, until it is granted again.
2. After `grant` has answered, the badge opens every door, until it is revoked.

**Also needed**
- `swipe` answers within 400 ms (median, in every region), `active` within 30 ms. `grant` and `revoke` within 1.5 s.
- A door that cannot find out gives no answer (an error). That is better than a wrong one.
- `active` may be up to five seconds behind.
