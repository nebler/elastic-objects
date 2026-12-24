# Demo contract (backend ↔ dashboard / load generator)

The backend is one Cloudflare Worker (`demo/worker`, run locally with `wrangler dev` on port 8787). It serves two modes of the same ticket sale:
- `plain`: one ordinary Durable Object (the baseline)
- `elastic`: the elastic-objects runtime

Regions (simulated locally with injected latency): `us-east`, `us-west`, `eu`, `asia`, `sa`.
On a real deployment they map to DO location hints.

All bodies are JSON. `:mode` is `plain` or `elastic`.

| Method | Path | Body / query | Response |
|---|---|---|---|
| POST | /api/:mode/reset | `{ tickets: number }` | `{ ok: true }` |
| POST | /api/:mode/buy | `{ region, userId }` | `{ ok: true, ticketId } \| { ok: false, reason: "sold_out" \| "overloaded" \| "error" }` |
| POST | /api/:mode/join | `{ region, userId }` (merge op: queue join / hype counter) | `{ ok: true }` |
| GET | /api/:mode/stock | `?region=eu` (read op) | `{ remaining: number, stalenessMs: number }` |
| GET | /api/:mode/stats | none | see below |
| GET | /api/:mode/audit | none | `{ sold: number, uniqueBuyers: number, duplicateTickets: number, oversold: number, ok: boolean }` |

`stats`:
```json
{
  "mode": "elastic",
  "leaderRegion": "us-east",
  "copies": { "us-east": 3, "eu": 2, "asia": 0, "us-west": 1, "sa": 0 },
  "shares": { "us-east": 1200, "eu": 800 },
  "opsPerSec": { "read": 0, "merge": 0, "exclusive": 0 },
  "errorsPerSec": 0,
  "p50Ms": 0, "p99Ms": 0,
  "sold": 0, "remaining": 0, "joined": 0,
  "events": [{ "t": 0, "kind": "spawn|retire|leader_move|borrow", "region": "eu", "detail": "" }]
}
```
In `plain` mode, `copies` has only the home region set to 1, and `shares` is `{}`.

The load generator (`demo/load`) drives either mode with a configurable rate, an op mix, a per-region traffic distribution that can shift over time ("follow the sun"), and spike scenarios. It reports client-side success/error rates and latency.
