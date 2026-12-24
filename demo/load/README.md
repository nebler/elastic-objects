# Load generator, control server, and mock backend

This directory drives the flash-sale demo (see `../CONTRACT.md`). It needs Bun and has no dependencies.

| File | What it is |
|---|---|
| `lib.ts` | The runner. It holds the scenarios, op mix, per-region weights ("follow the sun") and client-side metrics. |
| `http-pool.ts` | A small HTTP/1.1 keep-alive connection pool built on `Bun.connect`. |
| `cli.ts` | A command-line front end that prints one line per second. |
| `control-server.ts` | Runs on :8788 and lets the dashboard start and stop scenarios. It also proxies `/api/*`. |
| `mock-server.ts` | A fake backend that implements the contract, so you can develop without the real Worker. |

## Run

```sh
# backend: the real Worker (demo/worker, :8787) or the mock
bun run demo/load/mock-server.ts                 # :8787, or PORT=8796 ...

# CLI: same traffic to plain and elastic at once
bun run demo/load/cli.ts --list
bun run demo/load/cli.ts --scenario spike --base http://localhost:8787
bun run demo/load/cli.ts --scenario sellout --scale 0.5 --modes plain,elastic --json

# control server for the dashboard
BACKEND=http://localhost:8787 bun run demo/load/control-server.ts   # :8788
```

The control server reads these environment variables: `BACKEND`, `PORT` (default 8788), `MODES` (default `plain,elastic`), `SCALE` (multiplies every scenario's rate) and `MAX_INFLIGHT` (per mode, default 4096; the showcase uses 256) and `STATIC` (a directory to serve, the built dashboard in the showcase).

Control API:
- `GET /control/status` returns the scenario, elapsed time, current frame (rate and region weights) and per-mode client metrics: `okPerSec`, `errPerSec`, `errorRate`, `p50Ms`, `p99Ms`, `inflight`, error reasons and totals. `receipts` counts the ticket numbers buyers were given, and any repeats. `hostMs` is how long an empty request takes, which shows whether this computer is the bottleneck.
- `GET /control/scenarios` lists the scenarios.
- `POST /control/start {scenario, scale?, tickets?, drive?}` starts a scenario; `tickets` resets both sides first.
- `POST /control/drive {rate?, weights?, mix?, easeS?}` steers the running crowd. The story uses this.
- `POST /control/stop` stops the running scenario.
- `POST /control/reset {tickets}` resets both modes.
- `/api/*` is proxied to `BACKEND`.

## Scenarios

At scale 1, rates are in ops/s and apply per mode.

| name | what happens |
|---|---|
| `live` | A steady crowd, steered with `/control/drive`. |
| `ramp` | Ramps from 200 to 4,000 over 50 s, then holds. Mix is 80% reads, 15% joins, 5% buys. |
| `spike` | Runs at 400 for 10 s, jumps to 4,000 (10×) for 25 s, then drops back. |
| `shift` | Holds 2,500 while the crowd's region weights move from the US to the EU to Asia over 60 s. |
| `sellout` | Resets to 10,000 tickets, then sends a buy-heavy mix (50/20/30) at 4,000 until both modes report `sold_out`. |

The crowd is spread across five regions: `us-east`, `us-west`, `eu`, `asia` and `sa`. Every generated op goes to every mode with the same region and userId, so both sides see identical load. Buys use unique userIds, so `uniqueBuyers` should equal `sold` in the audit.

## Notes

- **Keep-alive.** Bun 1.2's `fetch` (and `node:http` under Bun) keeps only a small idle pool. Above roughly 200 concurrent requests it opens a new socket per request and runs out of ephemeral ports within seconds, which shows up as everything timing out. `http-pool.ts` keeps up to `MAX_INFLIGHT × modes` persistent sockets instead. Locally it sustains about 26k req/s with no TIME_WAIT churn. `https://` backends fall back to `fetch`.
- **Bounded concurrency.** When a mode already has `MAX_INFLIGHT` requests in flight, new ops are counted as `client_shed` errors instead of queuing in the generator. A non-zero `shed` in status means the generator, not the backend, is the limit.
- **Errors.** `sold_out` counts as a correct answer, not an error. Errors are `overloaded`, `timeout` (3 s), `network` and HTTP failures.
- **Mock dynamics.** These are fake numbers, but they have the right shape:
  - *plain* is one actor in us-east with about 1,000 ops/s of capacity. It answers `overloaded` once more than 250 ms of work is queued, and adds inter-region RTT taken from `experiments/simulation`.
  - *elastic* has per-region copies of about 700 ops/s each. A 4 Hz control loop spawns and retires them with hysteresis and a 400 ms boot time. Buys come from per-region escrow shares. A region that runs out borrows from the richest region, which emits a `borrow` event. The leader follows exclusive traffic, with a cooldown, which emits `leader_move`. Tickets are issued only after a share above 0 is decremented, so the audit shows 0 oversold.
- **Against the local Worker, use a low `SCALE`.** The full rates (4,000 ops/s per mode) are sized for the mock or a real deployment. The showcase uses `SCALE=0.0625` (250 ops/s at the peak).
