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

## Implementation notes and extensions (backend, `demo/worker`)

These are additions; nothing above changed meaning.

**Errors.** Every failure body is `{ ok: false, reason, detail? }`. The HTTP status is 200 for business outcomes (`sold_out`), **503 for `overloaded`**, 400 for a bad region, and 500 for `error`. `join` and `stock` can also return `{ ok: false, reason: "overloaded" }` (503). The `stock` success body is exactly `{ remaining, stalenessMs }`.

**What counts as "overloaded".** Each object has a virtual CPU (`CPU_MS_PER_OP`, default **5 ms**, so plain saturates near **200 ops/s**: the ~1k req/s DO limit scaled down 5×). It rejects at once when it holds more than `MAX_QUEUE_MS` (250 ms) of queued work. The Worker also sheds a mode's requests at once when more than `MAX_INFLIGHT` (300) are in flight, so a saturated local host fails fast instead of timing out.

**Fields.**
- `ticketId` is an integer in `[0, tickets)`.
- `events[].t` is unix ms. Event kinds also include `reclaim` (the leader took back unused shares) and `reset`.
- `opsPerSec.exclusive` counts `buy`, which is an escrow op: exclusive in meaning, served locally from a share.
- `errorsPerSec` counts `overloaded` and `error`, not `sold_out`.
- `p50Ms` / `p99Ms` are measured in the Worker over the last 5 s and include the injected latency.

**Extra stats fields (elastic):** `pool` (tokens still at the leader, not yet granted to any region) and `epoch` (increments on every reset). **Plain:** `queueMs` (current queue delay). **Both:** `total` (tickets that exist).

**Extra audit fields (elastic):** `unsoldTokens`, `minted`, and `conserved` (`unsoldTokens + sold == minted`).

**Extra endpoints:**

| Method | Path | Body | Response |
|---|---|---|---|
| POST | /api/elastic/move | `{ region }` | `{ ok: true }`: force a leader handoff to `region` |
| POST | /api/:mode/addtickets | `{ region, n }` | `{ ok: true, total }`: mints `n` more tickets (an exclusive op on the elastic side) |
| GET | /api/config | none | the settings in effect, the regions, and `runtime` (`Cloudflare-Workers` on the real backend, absent on the mock) |
| GET | /api/blood | none | self-test of the Blood wasm kernel |

**Reset semantics.** Each reset starts a new epoch with fresh DO names. Concurrent resets are serialized, and each mints exactly `tickets`.
