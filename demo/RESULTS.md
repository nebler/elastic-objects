# Local benchmark: plain DO vs elastic object

**Setup.** 2026-12-24, Apple M4 Pro (12 cores), shared with other workloads (load average 10–17 during the runs). The Worker ran on workerd directly (`npm run serve`), with the default settings and both sides in memory:

| setting | value |
|---|---|
| `CPU_MS_PER_OP` | 5, so one object is modelled at 200 ops/s |
| `MAX_QUEUE_MS` | 250 |
| `LATENCY_SCALE` | 1 |
| `DURABLE` | 0 |

Command: `node scripts/bench.mjs --rates 100,200,400,800 --secs 10 --warmup 5`. The load is open-loop: 80% stock, 15% join, 5% buy. Latency is measured at the client, covers answered requests, and includes the injected RTT.

`ok/s` is successes divided by the time from the first measured request until the last one was answered. Lag is how long the run overran, so a non-trivial value would mean the host was the limit.

| mode | offered/s | ok/s | refused | p50 ms | p99 ms | oversold | dup tickets | copies | lag s |
|---|---|---|---|---|---|---|---|---|---|
| plain | 100 | 98 | 0% | 84 | 166 | 0 | 0 | 1 | 0.2 |
| elastic | 100 | 100 | 0% | **12** | 19 | 0 | 0 | 5 | 0.0 |
| plain | 200 | 197 | 0% | 105 | 191 | 0 | 0 | 1 | 0.1 |
| elastic | 200 | 200 | 0% | **11** | 17 | 0 | 0 | 5 | 0.0 |
| plain | 400 | 193 | **49.9%** | 326 | 410 | 0 | 0 | 1 | 0.4 |
| elastic | 400 | **400** | 0% | 11 | 27 | 0 | 0 | 7 | 0.0 |
| plain | 800 | 193 | **75.0%** | 336 | 420 | 0 | 0 | 1 | 0.4 |
| elastic | 800 | **796** | 0% | 11 | 40 | 0 | 0 | 11 | 0.0 |

One run per row.

## Reading it

- **Plain** stays just under its modelled 200 ops/s and refuses the rest at once. Below that limit its p50 is mostly distance, because most clients are far from us-east.
- **Elastic** answers in-region: 2 ms of RTT, 5 ms of modelled CPU and a little queueing. It adds copies as load grows.
- **The multiple is not the result.** Elastic capacity here is N virtual CPUs in one process, so the table shows that the protocol lets copies share the work correctly. It does not show what hardware would deliver.
- **Correctness:** every run audited `oversold: 0` and `duplicateTickets: 0`.

## With durability on

The runtime can persist every acknowledged op (`--var DURABLE:1`). The plain object here does not, so these rows are not comparable with the table above:

| mode | offered/s | ok/s | p50 ms | p99 ms | lag s |
|---|---|---|---|---|---|
| elastic, durable | 100 | 100 | 13 | 131 | 0.0 |
| elastic, durable | 200 | 197 | 60 | 363 | 0.1 |
| elastic, durable | 400 | 296 | 3147 | 3926 | 3.5 |

Somewhere between 200 and 400 ops/s, local disk commits become the limit. The 400 row comes from an earlier run, against a runtime that was still being changed. See "Cost of durability" in `runtime/README.md`.

## What changed since the first version of this table

- `ok/s` used to divide by the nominal run length, which hid lag and showed plain above its own cap (236 at 600 offered). It now divides by elapsed time.
- The old "~600 req/s host ceiling" came from `wrangler dev`, not workerd. Its proxy, request logs and span export are gone from the benchmark.

## Fixed along the way (found by this benchmark and the dashboard)

1. **Per-op `setTimeout`s.** With a few hundred pending timers, workerd fired a 5 ms timer 800 ms late, so every DO now uses one coalescing timer (`coalescingClock`). The callee DO sleeps both legs of the injected latency, and node ticks use in-memory timers instead of a 50 ms alarm, which is a storage write per tick.
2. **Bench client.** Node's `fetch` opened a socket per in-flight request, ending in `EADDRNOTAVAIL` and stalled connects. It now uses a bounded keep-alive pool.
3. **Concurrent resets** could share an epoch and mint twice. Resets are now serialized, `init` is idempotent, and the epoch is persisted.
4. **Load generator collapse.** With 4,096 requests in flight allowed per mode, one slow second on a busy machine led to timeouts, each timeout opened a new socket, and workerd ended up holding 22,000 connections. The showcase now caps it at 256 per mode, and requests this computer drops are counted apart from the objects' refusals.
