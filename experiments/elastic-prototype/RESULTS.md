# Elastic objects: prototype results

Date: 2026-12-24. Runs used: 12 of about 13. The first run was a smoke test. Run 2 is invalid (see "What went wrong").

## Machine and setup

- Apple M4 Pro: 12 cores (8 performance, 4 efficiency), 24 GiB RAM, macOS 26.6.1 (arm64)
- rustc and cargo 1.85.0, release build with `codegen-units=1`. Blood 0.0.21 (`blood build --release`).
- **The machine was heavily loaded the whole time.** The load average was 22–43 on 12 cores, from other agents and processes. This is the biggest caveat, and the section on how to read the numbers explains how it was handled.
- Everything ran on one machine as threads in one process. There is no network, no persistence and no failure injection.

## Blood itself (check)

- `github.com/anomalyco/blood` is public. Release v0.0.21 installed into an isolated root (`../blood-src-download/toolchain`, `--no-default`; nothing was written to `$HOME`). It compiled the Blood kernel on the first try in a few seconds.
- **This matters for the hypothesis.** Blood's "effects" are compile-time-resolved *services* (`needs { S }`, provided by `provide { Layer }`) plus typed failures (`fails { E }`). See `docs/guide/effects.md`. They are **not resumable algebraic-effect handlers with first-class continuations**. Nothing in the docs lets you capture or serialize a suspended computation.
  - What the type system *does* give an elastic runtime:
    - **Purity.** A handler with an empty `needs {}` touches no ambient services.
    - **Read-only classification.** Params borrow as `view` unless they are `mut` or `move`, so "takes `s: State`" versus "takes `mut s: State`" is derivable.
    - **Plain-value state.** State can be serialized as a byte copy for POD data. `std.Portable` already marks values that may cross threads.
  - What it does **not** give: **commutativity**. "This op is a mergeable delta" has to be declared, through an annotation or CRDT library types. The compiler cannot infer it.
  - Continuations had to be reified by hand as an explicit state machine (`Cont { step, acc }`).

## Design of the prototype (`src/main.rs`, Rust)

- **Object.** 1024 counters (`Vec<i64>`, a plain value). 50% of ops hit key 0 (the hot key) unless the table says "uniform".
  - `Read(k)`
  - `Merge(k, +d)`: commutative delta
  - `Exclusive reserve(k, a)`: `if s[k] >= a { s[k] -= a }`, which depends on state and must be ordered
- Every op burns a calibrated amount of CPU (2 µs unless noted) to stand in for real handler work.
- **Baseline.** One thread applies ops in order. This is a Durable-Object-style actor.
- **Elastic(N).** N replica threads plus 1 leader thread, so N+1 threads.
  - The router sends Read and Merge round-robin to replicas, and Exclusive to the leader. Each Exclusive carries a vector clock: how many ops each replica had been sent before it.
  - Replicas append Merge deltas to a per-replica log and publish a "done" watermark. They **never block** and run ahead freely.
  - Before an Exclusive, the leader waits until every replica's watermark reaches the vector clock. It then folds exactly that prefix of deltas, so the Exclusive sees every earlier op.
  - The leader publishes a snapshot (an `Arc` of the state) at most every 50 µs, and always at runtime-inserted Fence ops (one after 256 ops with no Exclusive). Reads use the latest snapshot.
  - Routing is done before timing starts. The router itself ran at 24–130 M ops/s on one thread, so it was not the bottleneck at these rates.
- **Key-split(N).** The other automatic transformation: ops declare their key footprint, so the object splits into N independent sequential actors by `key % N`. Because one key is hot, the hottest shard gets 56% of ops at N=8, which caps speedup at about 1.78×.
- **Correctness checker.** Final state must equal the sequential reference. Every Exclusive outcome must equal the reference, which means linearizable in arrival order. Every Read must equal the reference *prefix* state at the snapshot version it reports, and its staleness in ops is recorded.

### How to read the numbers

With 3× CPU oversubscription, a single-threaded run gets well under one core, while a 9-thread run gets a bigger share of the machine. Raw wall-clock speedups are therefore **inflated**, sometimes beyond the Amdahl limit. To correct for this:

- Each config ran 3 times, interleaved, and the median and best are reported.
- A **CPU-normalized** throughput is reported: ops ÷ CPU time of the most-loaded thread, spin-waits included. This estimates throughput on dedicated cores.
- During the last two mixes of run 10 the machine was quieter: baselines ran at about 550k ops/s, close to the ideal 500k, and wall and CPU-normalized numbers agree. Those rows are the most trustworthy.

## Experiment 1+2: throughput (run 10, hot key 50%, 2 µs per op, 100k ops)

| mix R/M/X | Amdahl cap (N=8) | elastic N=1 (2 thr) | N=2 (3) | N=4 (5) | N=8 (9) | key-split N=8 | correct |
|---|---|---|---|---|---|---|---|
| 90/9/1 | 9.0 | 1.01× | 1.99× | 3.81× | **7.88×** | 1.76× | OK |
| 50/40/10 | 9.0 | 1.13× | 2.28× | 4.09× | **7.75×** | 1.73× | OK |
| 10/85/5 | 9.0 | 1.04× | 2.10× | 3.93× | **7.78×** | 1.77× | OK |
| 30/40/30 (quiet period) | 3.37 | 1.42× | **2.61× wall / 2.71× cpu** | 2.53× / 2.80× | 2.35× / 3.00× | 1.77× | OK |
| 10/10/80 (quiet period) | 1.25 | **1.15×** | 1.14× | 1.11× | 1.09× | **1.75×** | OK |

- Numbers are speedup over the baseline: CPU-normalized medians, except where "wall" is marked. Raw tables are in `raw_throughput_cpunorm.md`. The earlier run 3 (`raw_throughput.md`) shows the same shape with wall-clock numbers.
- In the quiet period, absolute baseline throughput was 541k–558k ops/s. Elastic peaked at 1.41M ops/s (30/40/30, N=2).

### Extra throughput runs

- **Uniform keys** (`raw_throughput_uniform.md`, run 8): key-split scales almost linearly, and its wall numbers beat elastic on every mix, including 10/10/80. Its wall speedups (7–34×) are inflated by the load effect above, but the ordering is clear.
- **20 µs per op** (`raw_throughput_cost20us.md`, run 9, 20k ops): same shape, with more noise. Elastic reached 5.3–5.8× at N=8 on the read- and merge-heavy mixes.

## Experiment 2b: open-loop latency (run 4, N=8, 2 µs per op, offered load × 500k ops/s)

| mix | offered | baseline p50 / p99 | elastic p50 / p99 | key-split p50 / p99 | elastic read staleness (mean / max ops) |
|---|---|---|---|---|---|
| 90/9/1 | 0.4× | 3.2 µs / 9.9 ms* | 3.3 µs / 7.4 ms | 3.2 µs / 14.9 ms | 494 / 4548 |
| 90/9/1 | 1.5× | 127 ms / 245 ms (queue grows) | **3.3 µs / 20 ms** | 7.2 ms / 75 ms | 5262 / 26k |
| 90/9/1 | 4× | 175 ms / 339 ms | **82 µs / 31 ms** | 18 ms / 157 ms | 28k / 65k |
| 50/40/10 | 0.4× | 2.5 µs / **14 µs** | 3.3 µs / **2.4 ms** | 3.2 µs / 0.59 ms | 109 / 1581 |
| 50/40/10 | 1.5× | 65 ms / 125 ms | **2.3 µs / 111 µs** | 3.0 µs / 310 µs | 38 / 463 |
| 50/40/10 | 4× | 124 ms / 245 ms | **2.3 µs / 319 µs** | 12.7 ms / 106 ms | 254 / 1919 |
| 10/10/80 | 0.4× | 2.2 µs / **8.4 µs** | 2.3 µs / **940 µs** | 2.2 µs / 8.0 ms | 18 / 384 |
| 10/10/80 | 1.5× | 117 ms / 299 ms | 149 ms / 207 ms (no help) | **2.9 µs / 273 µs** | 55k / 104k |
| 10/10/80 | 4× | 124 ms / 246 ms | 90 ms / 217 ms | 12 ms / 104 ms | 58k / 116k |

\* The 9.9 ms p99 at 0.4× is preemption noise from the loaded machine.

- A repeat (`raw_latency_run2.md`, run 11) hit a heavier load spike and is **unusable**: the baseline at 0.4× load had a 206 ms p50, so it got under 40% of a core. It is kept only as evidence of the noise.
- **Below capacity, elastic makes the tail worse.** p99 went from 14 µs to 2.4 ms on 50/40/10 and from 8 µs to 0.9 ms on 10/10/80. Each Exclusive waits on the slowest of N replicas to reach its watermark, and on a loaded box one of N is often descheduled.

## Experiment 3: live migration and fork (run 6, `raw_migrate_ack.md`)

Setup:

- State is an `i64` array.
- A long scan is suspended mid-flight with its continuation reified as `{step, acc}`.
- A pending effect queue holds 10,000 ops, about 170 KB.
- The source stops and serializes, the bytes go over `mpsc` to another thread, and the destination deserializes, resumes the scan from the continuation, then drains the queue.
- **Pause** is the time from the source stopping to the destination resuming. Network time is *estimated* at 10 Gbps, not measured.

| state | stop-and-copy pause | + 10 Gbps est | pre-copy pause (dirty set + queue only) | bytes during pre-copy pause | fork (clone) | correct |
|---|---|---|---|---|---|---|
| 8 KiB | 0.17 ms | 0.31 ms | 0.15 ms | 182 KB | ~0 | OK |
| 1 MiB | 0.50 ms | 1.5 ms | 0.18 ms | 230 KB | 0.03–0.05 ms | OK |
| 8 MiB | 2.8 ms | 9.7 ms | 0.17 ms | 231 KB | 0.25–1.3 ms | OK |
| 32 MiB | 10.3 ms | 37 ms | 2.1 ms | 231 KB | 1.6–5.6 ms | OK |
| 256 MiB | 107 ms | 322 ms | 3.1 ms | 231 KB | 17–79 ms | OK |

- The earlier run 5 (`raw_migrate.md`) was taken under less load. It gave stop-and-copy 65 ms at 256 MiB and 0.33 ms at 1 MiB.
- **Stop-and-copy** pause grows linearly, at roughly 0.3–0.4 ms per MB in-process, before any network time.
- **Pre-copy** ships the full state in the background while the object keeps serving, then pauses only to ship the dirty keys, the pending queue and the continuation. With value state, dirty tracking is just a bitset over keys.
- Pause time stays nearly flat in state size and is dominated by the pending queue. The 2–3 ms pauses at 32–256 MiB are probably cache and memory pressure plus the machine's load, since only about 230 KB moves.

## Experiment 4: correctness

- **Rust prototype:** 0 mismatches in every rep of every run, with no exceptions in any category:
  - final state equals the sequential reference, which shows Merge ops converge;
  - every Exclusive outcome matches the reference, so Exclusives are linearizable in arrival order;
  - every Read equals the reference prefix state at its snapshot version.
- **Blood kernel:** `equal=true` in all 24 invocations.
- Read *staleness* is the price. Under saturation, replicas run far ahead of the leader, so reads lagged by tens of thousands of ops (see the `stale_ops` columns). The prototype has no backpressure, so staleness is unbounded under overload. A real system needs bounded staleness, read-your-writes tokens, or backpressure on replicas.

## Blood kernel (`blood/main.blood`, runs 7 and 12, `raw_blood*.txt`)

This is a bulk-synchronous variant of the same idea, written in Blood:

- Merge ops (a pure fn, no `needs`) are folded in parallel with `std.tasks.par_map` over N partial-state shards.
- Deltas are summed.
- Each Exclusive runs serially as a fence.
- The result is checked against a sequential reference.

| excl % | seq ops/s | elastic, 1 thread | elastic, 8 threads | equal |
|---|---|---|---|---|
| 0 | 71k–153k | 60k–142k | **433k–1.05M (6–7×)** | true |
| 1 | 97k–124k | 127k | 150k–265k (1.5–2×) | true |
| 10 | 52k–75k | 41k–73k | **34k–49k (0.65×, worse)** | true |
| 50 | 74k–79k | 46k–49k | **24k–28k (0.35×, worse)** | true |

- Lesson: **a barrier per Exclusive kills it** once Exclusives exceed about 1–5%. The pipelined design in the Rust prototype (replicas run ahead and the leader waits only on per-replica watermarks) still gave 7.8× at 10% Exclusive.
- Don't compare Blood and Rust absolute numbers. Blood's burn loop ran about 3–5× slower per op, and I didn't investigate whether that was codegen or machine load.

## Where the idea wins and where it collapses

- **Wins:**
  - Read- and merge-dominated hot objects (≤10% Exclusive): about 7.8× at N=8, close to linear, with correct results.
  - Overload latency: p99 of 0.1–0.3 ms where the actor's queue grows without bound (125–245 ms).
  - Migration and fork of value state: pre-copy pauses of about 0.2 ms up to 8 MiB.
- **Loses:**
  - Exclusive-heavy mixes are capped by Amdahl (the leader runs every Exclusive). At 30% Exclusive it peaked at 2.6× with N=2, and adding replicas made it *worse*, because the fence cost grows with N. At 80% Exclusive the gain is ≤1.15×.
  - When exclusives touch many keys, **key-split beats elastic** (1.75× hot, roughly linear uniform). This only works because the ops declared a key footprint. The best runtime would probably combine both: split by footprint, then replicate within a hot shard.
  - Below capacity, elastic *hurts* tail latency (14 µs to 2.4 ms p99), because the fences wait on the slowest replica.
  - Reads are only snapshot-consistent and can be very stale under overload.
- **Not shown by this prototype:**
  - Real network costs: fence round-trips across machines would be on the order of 100× worse than cross-thread.
  - Replica failure or recovery.
  - Automatic detection of commutativity.
  - Serializing real continuations. Blood doesn't expose them, so the scan's continuation was reified by hand.

## What went wrong

1. **Run 2 is invalid.** A compile error (`extern` blocks must be `unsafe` in Rust 1.85) went unnoticed, so the *old* binary ran without the P-core QoS hint and with a calibration skewed by preemption. The baseline came out at 93–158k ops/s, and N=1 configs came out 2–3× "faster" than the baseline. Kept as `raw_run2_invalid_noqos.md`.
2. **Load from other processes** (load average 22–43) inflated wall-clock speedups beyond Amdahl caps (for example 11.6× on 9 threads). This led to the median-of-3, best-of-3 and CPU-normalized reporting. macOS doesn't allow pinning threads to cores; the only lever is a QoS hint.
3. **First pre-copy run (run 5):** the 256 MiB pause was 20 ms because the destination was still installing round 1 when the source stopped. Fixed by switching over only after an ack (run 6): 3 ms.
4. **Saturation staleness numbers are not meaningful.** Replicas run ahead without bound, so read staleness in saturation tables mostly reflects missing backpressure. Use the open-loop table for staleness.

## Files

- `src/main.rs`: the prototype. Run with `cargo run --release -- throughput|latency|migrate [--m --cost --hot --ns --reps]`.
- `blood/main.blood`, `blood/package.blood`: the Blood kernel. Build with `blood build --release -o elastic-blood`, then run `BLOOD_THREADS=8 M=200000 PCT=1 ./elastic-blood`.
- `raw_*.md` / `raw_*.txt`: the raw output of each run, with `uptime` before and after.
