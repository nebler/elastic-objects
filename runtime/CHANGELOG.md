# Changelog

## Unreleased

Fixes from review round 1 (`reviews/round1.md`).

- **Data loss:** a node whose recovery failed several times (a read error, or a rollback to older code that kept being called) could start on part of its log. It then forgot acknowledged ops and ran keyed ops again.
- `migrate` may rename or remove a field. The node used to refuse its own state.
- An upgraded copy migrates what an older leader sends. An older copy no longer joins state of a newer version: it forwards.
- Tokens in a lost gossip message are found again when others are short, instead of being taken for sold.
- New: `escrow.leaseMs`. A dead copy then stops blocking "sold out".
- **Breaking:** a key that comes back with other arguments is refused.
- `destroy()` removes the object that exists when it is called, not one created while it was on its way.
- The router no longer turns the leader's "did not run" into "unknown" by asking a silent copy too.
- A merge on a copy that is cut off from the leader costs the same however many are waiting.
- `do.ts`: only `handle` can be called over RPC, a node checks its own name, and a node that cannot recover keeps its alarm.
- A copy that never answered its start is stopped later. It used to stay in every `audit()` for ever.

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
