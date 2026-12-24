# Local benchmark: plain DO vs elastic object

**Setup.** 2026-12-24, Apple M4 Pro (12 cores), shared with other agents' workloads (load average 5–27 during runs). `wrangler dev` 4.177.0, default settings:

| setting | value |
|---|---|
| `CPU_MS_PER_OP` | 5, so plain's modelled cap is 200 ops/s |
| `MAX_QUEUE_MS` | 250 |
| `LATENCY_SCALE` | 1 |

Command: `node scripts/bench.mjs --rates … --secs 10 --warmup 5`. The load is open-loop: 80% stock, 15% join, 5% buy. Client regions are weighted us-east .35, eu .30, us-west .15, asia .15, sa .05. Latency is measured client-side and includes injected RTT.

> **Note (from review):** `ok/s` divides by the nominal run length, not elapsed time, so it overstates throughput (that is why plain shows above its 200 ops/s cap). Rows at 600 ops/s are limited by the local host. See REVIEW.md.


| mode | offered/s | ok/s | errors | p50 ms | p99 ms | oversold | dup tickets | copies | load avg |
|---|---|---|---|---|---|---|---|---|---|
| plain | 100 | 100 | 0% | 94 | 196 | 0 | 0 | 1 | ~20 |
| elastic | 100 | 100 | 0% | 20 | 150 | 0 | 0 | 4 | ~20 |
| plain | 200 | 200 | 0% | 113 | 206 | 0 | 0 | 1 | ~8 |
| elastic | 200 | 200 | 0% | **15** | **38** | 0 | 0 | 5 | ~8 |
| plain | 400 | 200 | **50% overloaded** | 397 | 511 | 0 | 0 | 1 | ~7 |
| elastic | 400 | **400** | **0%** | 118 | 1129 | 0 | 0 | 7 | ~7 |
| plain | 600 | 236 | 61% overloaded | 2045 | 2975 | 0 | 0 | 1 | ~6 |
| elastic | 600 | 600 | 0% | 1970 | 2957 | 0 | 0 | 7 | ~6 |

## Reading it

- **Plain** is RTT-bound below capacity: p50 about 100 ms, because most clients are far from us-east. It saturates exactly at its modelled 200 ops/s and sheds the rest with `overloaded` (HTTP 503) at once.
- **Elastic** serves reads, joins and buys in-region. Its p50 is 15–20 ms, made up of 2 ms of RTT plus the virtual-CPU queue. It spawned one copy per region, then more where copies were busy. At 2× plain's capacity it still had no errors.
- **At 600/s and above, the local host is the bottleneck for both modes.** One workerd thread and the HTTP stack top out near 600 req/s on this machine (a trivial route measured 550–675 req/s). Queueing then happens before the Worker runs.
- **Correctness:** every run audited `oversold: 0`, `duplicateTickets: 0` and `conserved: true`.
- **Noise:** one elastic run at 200/s during a load spike (load average about 20) showed a 19 s p50 with no errors. That is queueing outside the Worker; it did not reproduce in 3 later runs.
- **Leader moves:** handoffs seen locally paused exclusive ops for about 170 ms (us-east → eu), which is mostly one RTT for the catch-up message.

## Fixed along the way (found by this benchmark and the dashboard)

1. **Per-op `setTimeout`s.** With a few hundred pending timers, workerd fired a 5 ms timer 800 ms late, so every DO now uses one coalescing timer (`coalescingClock`). The callee DO sleeps both legs of the injected latency, and node ticks use in-memory timers instead of a 50 ms alarm, which is a storage write per tick.
2. **Bench client.** Node's `fetch` opened a socket per in-flight request, ending in `EADDRNOTAVAIL` and stalled connects. It now uses a bounded keep-alive pool.
3. **Concurrent resets** could share an epoch and mint twice. Resets are now serialized, `init` is idempotent, and the epoch is persisted.
