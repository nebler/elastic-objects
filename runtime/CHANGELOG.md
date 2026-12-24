# Changelog

## 0.2.0 (2026-12-24)

Fixes for two independent reviews (`reviews/`) and the limits study (`experiments/limits/BUGS.md`). `REVIEW.md`, "Round 2", maps each finding to its test. The `defineElastic` API still works; what may need a change in your code is marked **breaking**.

### Safety

- Numbers of units are checked wherever they enter (`take`, `mint`, `escrow.total`, borrows). A negative or fractional number, `NaN` or an absurd size is refused with `ran: "no"`.
- Methods are atomic. One that throws leaves state, tokens, mints, `seq` and the journal as they were.
- **Breaking:** state is read-only inside a method. `s.n++` throws; it used to be acknowledged and lost. Inherited names (`s.m["constructor"]`, `s.m.hasOwnProperty`) are `undefined`. A method that returns a promise, a class instance or a typed array other than `Uint8Array` is refused.
- Any string works as a map key, `constructor`, `__proto__` and the journal's own tag included. New: `lattice.get`, `lattice.put`, `lattice.child`.
- Messages and checkpoints carry a protocol version and the state's schema. Writes that a peer cannot understand are kept by the sender, not dropped. Old code does not start on newer state. New in `defineElastic`: `version`, `migrate`. Missing top-level fields are filled in.
- `audit()` counts spent tokens itself and finds tokens that vanished or are in two places. New: `spent`, `problems`. `consistent` is false whenever one of these checks fails.

### New in the core

- Many objects per definition: `client.get(id)`. `create` (idempotent) and `destroy`. `reset` is no longer the way to create.
- Idempotency keys: `call(region, op, args, { key, first })`.
- **Breaking:** a failure is `{ ok: false, reason, code, ran, retryable, detail }`. Lifecycle and admin calls throw `ElasticError`.
- Every message has a deadline: `rpcTimeoutMs`, `opTimeoutMs`, `releaseTimeoutMs`. Spawns run outside the control lock.
- `Deps.secret` and the client's `secret` refuse messages from outside.

### Behaviour

- An idle object stops all timers and alarms.
- Routers ask the directory once per object. Answers to ops carry topology changes. `topologyTtlMs` is now 30 s and only triggers a background refresh.
- **Breaking:** `stalenessMs` is an upper bound on the age of what a read may miss, so it is larger than before, and not 0 at the leader. The old meaning is `sinceSyncMs`.
- "Sold out" is only said if every holder was asked. While a holder does not answer, the op is refused with `unreachable`.
- An order for many units is filled whole if the object has them.
- A copy that is not heard from for 5 s leaves the routing table. Routers avoid a node that did not answer for 2 s.
- A leader move pauses for one round trip instead of two.
- Finished nodes delete their log.
- The directory orders topologies by leader generation too, so a sealed leader cannot point routers back at itself.

### For hosts

- `Deps.setTick(ms, keepAlive)`: arm an alarm only with `keepAlive`.
- `Clock.after(ms, f)` (optional) makes deadlines cancellable.
- `names.parse(name)` returns `cls` and `id`. Look definitions up by `cls`.
- Journals written by 0.1 are refused, not migrated.
