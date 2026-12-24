# A third primitive: synthesis of 3 agents, 37 runs (2026-12-24)

Files: research/prior-art.md · experiments/elastic-prototype/RESULTS.md (Rust + Blood prototype) · experiments/simulation/RESULTS.md (multi-region simulation)

## Finding
The primitive worth building is the **Lattice / Elastic Object**: one logical object whose methods are
sorted into three groups. The Blood compiler infers the first two and the programmer declares the third:
- **read**: served from regional snapshot replicas, with bounded staleness
- **merge**: commutative, applied on N replicas anywhere and combined by delta gossip (CALM / CRDT)
- **exclusive**: one leader that migrates toward where its exclusive ops come from

Underneath sit **Splittable Objects** (state that can't be merged is split into key-range tablets) and
**Replayable Objects** (deterministic replay, which Blood can prove at compile time, for replication and migration).

## Evidence
- Prototype (1 machine, 8 replicas): 7.8–7.9x throughput at <=10% exclusive ops, vs 1.75x for splitting by key.
  0 correctness mismatches. Pre-copy migration pauses ~0.2 ms (<=8 MiB) and 2–3 ms (256 MiB).
- Simulation (5 regions): ceiling for one hot key is ~1000 / exclusive fraction ops/s. At the default 80/15/5 mix
  that is 12k ops/s (48k with batching) vs 4k for a Durable Object. Spike test: 100% served vs 54%. Remote reads ~3 ms vs 70–160 ms.
- Continuation shipping (compute moves to data) wins once a request makes >=2 dependent remote calls (105 vs 638 ms at 8 calls).

## Limits
- Hot keys dominated by exclusive ops: nothing helps. Splitting by key beats elastic once exclusive ops reach about 30% or more.
- Under capacity, elastic adds p99 latency (2.4 ms vs 14 us), because each exclusive op waits for the slowest replica.
- Blood's effects are compile-time services, not resumable handlers (v0.0.21). Commutativity must be declared,
  and continuations have to be written out by hand.
- Not modelled: failures, partitions, real network.

## Next steps
1. Add `merge` / `exclusive` annotations and a `Lattice` trait in Blood, and generate the classifier.
2. Add backpressure and bounded staleness to the prototype, then run it on 3 real regions.
3. Handle invariants that need coordination (balance >= 0) with escrow, so exclusive ops can become merge ops.
