# Changelog

## 0.3.0 (unreleased)

A new API. State is made of typed fields, and escrow is a kind of field instead of a kind of method. `CONTRACT.md` says what is promised, `V2-NOTES.md` how it differs from the reviewers' sketch.

- **Breaking:** `defineElastic` takes `state` (fields: `quantity`, `counter`, `max`, `set`, `log`, `register`, `table`, `each`), `create` and `methods`. `join`, deltas, `migrate` and `ctx.replica` are gone: they are generated. The old form is internal.
- **Breaking:** calls are typed: `elasticClient(def, binding).get(id, { region }).method(args, { key, first, timeoutMs })`. They return the method's result and throw `ElasticError`. Exclusive results are no longer wrapped in `{ result, seq }`, and merges can return something.
- **Breaking:** entry points. `elasticObject` and `elasticClient` moved to `/cloudflare`; the simulator is behind `/test`; `/core` is for adapters.
- New: several quantities per object, `take` and `put` in any merge or exclusive method, all in one atomic step.
- New: the router repeats a call that has an idempotency key after an ambiguous failure. A call that may have run is never reported as `ran: "no"` because a later attempt did not.
- New: `simulate` and `explore`.
- Nodes that disagree about what kind of data a field is refuse each other's state.
- `fresh` is now `sees: "acknowledged"`. The method class `escrow` and `config.cpuMs.escrow` are gone: such methods are merges.
- `escrow.minChunk` counts typical takes of a quantity, not units.
- `stats()` and `audit()` report each quantity (`pools`), and `stats().client` counts calls per method.
- **Breaking, for hosts:** messages (protocol 3) and journals (format 3) cannot be mixed with earlier ones. Journals written by 0.2 are refused, not migrated.

Fix from the adaptive study (`plan/adaptive.md`).

- **A confirmed write could be lost when a copy stopped**, if a second gossip started while the copy's last one was under way and the first message was lost. Nothing in the runtime starts a second gossip there today except the internal `flush` message, so no caller could reach it. The two now share one round. The stress harness does not see this; a direct test and a mutant do.

Fixes from the assurance round (`plan/assurance.md`). Except for the last three, the stress harness found them by itself.

- **A keyed call could run twice** if the network delivered one message with `first: true` twice, and the copy had forwarded it the first time (it had just restarted) or was retiring the second time. A copy now promises not to run what it forwards, and answers what it has run. (First reported by the failover work, `plan/failover.md`.)
- **A read could be older than it said.** A read that was waiting on a copy when that copy learned that its leader runs a newer version was served from state that no longer followed the leader. It is now forwarded.
- **A repeated call was told `ran: "no"` by somebody who could not know.** With a key and without `first: true`, a leader that was moving, a node that could not recover or an unreachable directory said "did not run", although an earlier call with the key may have. The answer is now `unknown`, and the router goes on trying within its deadline. Only the leader says `no`, after looking.
- The router's last repeat of a keyed call could leave after `opTimeoutMs`, if the lookup before it was slow, and reach a leader that had forgotten the key.
- `create` could fail for ever, although the object served, if the answer to its first message was lost and the leader kept moving.
- `destroy` with the leader down did not know copies that had been unlisted a moment before: they went on, and `silent` did not name them.
- Units granted to a copy that never got the answer stayed on their way until somebody bought in that region. The copy now asks again by itself.
- **Half a write became visible.** A copy on older code whose leader had been upgraded kept back the fields that the new version renames or removes, and sent the rest of the same write. Until that copy was upgraded too, others saw a write without its renamed field, and the copy could not retire. It now sends whole writes, and the leader migrates them.
- `audit()` that was overtaken by `destroy` or `reset` reported lost units. It now fails with `retired`.
- `audit()` compares each quantity in the state with the books.
- `reset` waits until the old nodes have stopped, like `destroy`, and returns `{ silent }`. It used to return nothing.
- The simulator runs two to three times faster in Node, with the same results for the same seed. It can fail reads and writes of a node's storage (`storageFault`).

Fixes from review round 3 (`reviews/round3.md`).

- **Wrong data:** a copy's report that reached the leader after the copy had finished and its slots were compacted was joined again. Counters counted twice, and dropped log records came back.
- A copy that had missed many leader moves could stay out of contact for ever, because each message went through every former leader and timed out. Sealed leaders now learn a shorter way.
- `destroy` stops the copies itself if the leader does not answer, and lists those it cannot reach. They used to go on, and `silent` named only the leader.
- A leader without room for keys said `ran: "no"` for an exclusive call that a copy on older code may have run as a merge.
- Units of a removed quantity that an old copy put, or never received, are written off instead of going back into the pool.

Fixes from review round 2 (`reviews/round2.md`).

- A key is never forgotten within twice `opTimeoutMs`. A node without room refuses new keyed calls (`overloaded`). **Breaking:** `keys.ttlMs` must be at least twice `opTimeoutMs`. Keys keep their age in a leader move.
- `destroy` stops every node before it returns, and returns `silent`: the nodes it could not reach.
- New: `log.dropWhile`. The leader compacts slots of finished copies and markers of deleted rows.
- **Breaking:** a removed field must be listed in `removed`. `renamed` may list several old names. A deploy that skipped a version used to drop renamed fields silently.
- Types: rows, registers and records are `Readonly`. A method cannot return a handle, a function, an iterator or the result of `take`. An `async` method or `create` is refused when the object is defined.
- Data loss: after a restart, a key that was forgotten and used again could be dropped too early, and a retry ran twice.
- A router on older code that takes a write for a read is refused. It used to repeat the call.
- A keyed merge that a copy had not reported ran again if the method had become exclusive.
- One call is never repeated into a new object under the same id. The deadline covers the first directory lookup.
- A method that changes its arguments no longer changes them for its next run. Object and array arguments have different fingerprints.
- Units put on a copy that cannot reach the leader are no longer reported as "none left" there. `sees: "acknowledged"` can take the units it sees.
- An idle heartbeat from an older leader made an upgraded copy forward everything. Writes that a copy keeps back count in `stalenessMs`.
- `destroy` left parts of large log rows on disk after a checkpoint and a restart.
- `explore` failed on `bigint` records. Callbacks on a stored `Uint8Array` could write to it.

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
