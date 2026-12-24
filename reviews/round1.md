# Review round 1 (RR1): is everything in 233f2d8 really fixed?

Reviewed 2026-12-24 at `233f2d8`. All fixes below are in the working tree. Everything was run in the simulator or in local workerd on a busy laptop. Nothing was deployed.

## Verdict

**No, not everything was fixed. Most of it was.** The original failures no longer happen, and the token accounting held up against every attack. But the new code could lose acknowledged ops, and version skew only worked for the cases its tests covered.

- **One critical bug:** a node that failed to recover a few times could start on part of its log. It then forgot acknowledged ops and ran keyed ops a second time.
- **Three high bugs in version skew:** the documented use of `migrate` could stop an object, serve wrong reads, or crash old copies.
- **Contained bugs are fixed,** each with a test that fails on `233f2d8`. What is left is listed under [Open](#open).

After the fixes I would build the typed v2 API on this core. I would not call it production-ready: nothing has run on deployed Durable Objects, and the open items matter there.

## 1. The original evidence, run again

| Evidence | Result on `233f2d8` |
|---|---|
| Limits bug tests (`npm run bugs`), unchanged | 13 of 13 pass |
| Platform probes, unchanged (`round1/platform-probes.txt`) | The fixed findings no longer show. `oneRetire` and `forgedBorrow` still succeed, because they set no `secret` and the default is none |
| API probes | Probe 4 stopped the script, because the op is now refused. Ported to `round1/api-probes.ts`: it prints the outcome, and a keyed retry is added. The fixed findings no longer show. Probes 7 and 8 (wrong merges) behave as before, as `REVIEW.md` says |
| Worker probes (`worker/run.sh`) | **Not run**: they start 2,000 objects, and this Mac is short on memory. The workers test for idle objects passes |

**Tests that were weaker than the claim:**

- *Version skew.* The "changed field" case kept the same top-level names, so a rename was never tried. The randomized test hid that upgraded copies ran on unmigrated state: it did not look at copies' reads.
- *Rollback refused.* The test asked the old code once. At the 25th call it accepted (finding 1).
- *Forged messages.* Tested in the simulator only, where a node has no other methods and knows its own name.

## 2. Findings

Tests are in `runtime/test/round3.sim.test.ts` unless another file is named.

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **Critical** | Repeated failed recovery drops the end of the log | Fixed |
| 2 | **High** | Renaming or removing a field with `version` and `migrate` stops the object | Fixed |
| 3 | **High** | An upgraded copy does not migrate what an older leader sends | Fixed |
| 4 | **High** | An old copy joins state of a newer version | Fixed |
| 5 | Medium | `secret` could be bypassed on Cloudflare | Fixed |
| 6 | Medium | A dead copy blocks "sold out" for ever | Fixed behind an option |
| 7 | Medium | A late `destroy` removes the object created after it | Fixed |
| 8 | Medium | A key with other arguments gets the first call's answer | Fixed |
| 9 | Medium | Merges get slower the longer the leader is away | Fixed |
| 10 | Medium | Tokens in a lost gossip are taken for sold | Fixed |
| 11 | Medium | A node that cannot recover loses its alarm | Fixed |
| 12 | Low | The router turns a clear "did not run" into "unknown" | Fixed |
| 13 | Low | A copy that never started is never forgotten | Fixed |
| 14 | Low | A read could be sent to a node with an empty name | Fixed |
| 15 | Low | Views leaked writable state through property descriptors, and made `lattice.sum` slow | Fixed |

### 1. Critical: repeated failed recovery drops acknowledged ops

`Journal.load()` did not reset its row counter. Each failed recovery on the same instance added to it, and at 512 the next load stopped early. The node then started on a shortened log.

- **How it happens:** a few failed disk reads, or a rollback to older code while clients keep calling.
- **Found by** the stress harness, seed 3: exclusive `seq` went from 61 back to 54, and a keyed op that had answered `seq` 59 ran again as 56.
- **Tests:** "a node that fails to recover many times still finds its whole log" (18 of 50 ops were lost before the fix) and "old code refuses newer state however often it is asked" (the 25th call was accepted).

### 2–4. High: version skew

- **2.** A node refused its own state if the new code lacked one of the old fields, before `migrate` could run. The error told the operator to deploy the newer code, which was already running. Test: "a field can be renamed or removed ...".
- **3.** Copies filled in missing fields but never called `migrate` on snapshots and deltas. Reads threw or were wrong. Test: "an upgraded copy migrates ...".
- **4.** A copy older than its leader forwarded ops but still ran its old `join` on the new state. If that throws, the node restarts, again and again. It now joins nothing, forwards, and hands its tokens back. Test: "an old copy does not join ...".
- "three versions at once lose nothing" covers a leader move in the middle of a rollout: 360 acknowledged increments, 360 at the end.

`migrate` also receives deltas, with empty fields left out. The README did not say so. It does now.

### 5. Medium: the secret could be bypassed

TypeScript's `private` does not hide a method from RPC. Anyone with the binding could call `setTick(null)` without the secret and stop a node's timers and alarm. The first caller after an eviction could also give the node a wrong name, and the object then failed. Methods are now `#private`, and a node checks its name against its own id. Test: `workers.test.ts`, "with a secret, holding the binding is not enough".

The rest of the check is sound: the comparison does not stop at the first difference, the secret is in no log, error or journal, and it can be rotated. It is one secret for all objects of a class, so it does not separate tenants.

### 6. Medium: the dead copy (the worker's open question)

**Is there a safe way to reclaim? To stop waiting, yes. To sell the tickets again, no.** A silent copy may have sold and acknowledged tickets since its last gossip, and only its disk knows which. A lease shows when it *stopped* selling, not *what* it sold. Fencing does not help either.

Implemented as `escrow.leaseMs`, off by default:

- A copy sells only within `leaseMs` of its last answered gossip, counted from when it sent it.
- After 1.1 × `leaseMs` the leader stops waiting for it, and "sold out" can be said. The tokens are never issued again.
- If the copy returns, its unsold tokens go back on sale.
- Clock error costs accuracy ("sold out" too early), never an oversell.

Tests: the two under `escrow.leaseMs`, one with clocks 60 s wrong. Half of the stress seeds use it.

**Selling the tickets again** needs one of these, and I implemented neither:

1. A copy acknowledges a sale only once the leader has recorded it. This costs the round trip that escrow exists to avoid. It could be limited to the last units.
2. Each copy's log is replicated to a second place before the reply, and the leader can read it there.

### 7–15

- **7.** `destroy` now names the epoch it means. Test: "a destroy that arrives late ...". `reset` has the same hazard and still erases whatever exists.
- **8.** A key now stores a hash of the arguments. Different arguments are refused as `bad_argument`. This is a breaking change for callers who put a timestamp in a retry.
- **9.** Each merge copied everything still unsent. With 10,000 unsent entries a merge took 7.6 ms of real CPU; it now takes about 3 µs (measured, `round1/probes.ts views`). This was new in round 2.
- **10.** A `release` left out tokens that an earlier, lost gossip was carrying. In the test, 4 of 10 free tickets were reported as sold out.
- **11.** The platform gives up on an alarm that keeps throwing. After a rollback, a copy holding acknowledged writes might then never be woken. Test: `workers.test.ts`, "a node that cannot recover keeps its alarm".
- **12.** After the leader's `unreachable`, `ran: "no"`, the router tried a copy, often the dead one, and reported `unknown`.
- **13.** It stayed in every `audit()` and keyed retry, and after a leader restart `stalenessMs` was unknown for good.
- **14.** This happened while an object was being destroyed or made again. Found by stress seeds 164, 168, 174 and 190.
- **15.** `lattice.sum` over 100,000 entries took 283 ms through a view and now takes 15 ms (measured, noisy). An author's own loop over a large state still pays for the view.

## 3. Attacks that found nothing

- **Atomic handlers:** throwing and mutating handlers (the original probes, and bad orders in the stress run). Tokens, mints and `seq` stayed intact. For async handlers and returned state references I read the code and relied on the worker's tests.
- **Keys:** retries on another copy, across leader moves and restarts, and first attempts arriving up to 5 s after their retry.
- **`ran: "no"`:** no op reported that way had run, in any stress seed after the fixes.
- **Sleep:** ops arriving around the moment of sleep, and waking after 9 s. No tokens were stranded.
- **Racing `create` and `destroy`** under load, with late and repeated messages.

## 4. Stress

`runtime/test/stress.sim.test.ts` mixes every feature. Each op leaves a mark for every time it ran. It checks:

- no token in two places, and no ticket sold twice;
- no acknowledged op missing, and none run twice;
- nothing reported as `ran: "no"` ran;
- one live leader per epoch, copies converge, and `audit()` has no problems.

| Code | Seeds | Failures |
|---|---|---|
| `233f2d8` | 1–12 | **7** (1, 3, 6, 7, 9, 10, 12) |
| After fix 1 and the version fixes | 1–30 | 0 |
| The same, plus fixes 7 and 9 | 101–200 | 5: seeds 164, 168, 174, 190 were finding 14. Seed 144 was a mistake in the harness, which counted a leader that was still recovering |
| Final code | 144, 164, 168, 174, 190 | 0 |
| Final code | 201–260 | 0 |
| Final code, together with all older randomized harnesses at `SEEDS=150` | 1–150 | 0 (all 113 simulator tests pass) |

The 100-seed run had 175,369 acknowledged ops, 6,219 "sold out" answers, 30,116 replayed keys and 16,885 ambiguous failures.

**Can the harness fail?** I broke five mechanisms, with 5 seeds each. It caught three: the key promise, token returns applied twice, and keys lost in a leader move. It missed the output gate, which `crash.sim.test.ts` covers, and copies that do not migrate, which has its own test.

**Tests:** 113 simulator, 9 workers, 14 examples and 13 limits tests pass, and the Rivet adapter type-checks. I did not run the Rivet suite. Two older workers tests sometimes miss a count (crashes or leader moves) when the laptop is busy; the crash count also fails on `233f2d8`.

## Open

| Severity | What | Note |
|---|---|---|
| Medium | After `destroy()` returns, a router with an old route can still get ops acknowledged by a copy. They are lost | Measured in the simulator: 90–230 ms. As long as the partition if the copy is cut off. Closing it needs a lease on serving. Documented |
| Medium | Keys last 10 minutes only below 33 keyed writes a second. At 1,000 a second they last 20 s, and then a retry runs again | Documented. A real fix keeps keys outside the replicated state |
| Medium | Without a `secret`, any code with the binding can retire a node or take its tokens | Default on Cloudflare. Documented |
| Low | A key used again after `destroy` and `create` runs again | Documented |
| Low | If the next leader is replaced by older code between the two steps of a move, exclusive ops stop until newer code is deployed | From reading the code; not reproduced |
| Low | "Sold out" can be a few tickets early while tokens are on their way to a copy | As before, documented |
| – | P8, P9, P12, P13, P14 and the untyped API | Still not done, as `REVIEW.md` says |

## For whoever builds the v2 API

1. **Generate `migrate` and `join` from the field types.** `migrate` must accept partial deltas and commute with `join`. Hand-written ones will get this wrong.
2. **Use the lattice helpers on large state.** Handlers see it through a proxy, and plain loops over it are several times slower.
3. **Keys cover the arguments.** Do not let the client add a timestamp or a random id to a keyed call.
4. **Every pool needs its own books.** `share`, `returning`, grants and `held` assume one pool per object today.
5. **`ran: "no"` is a promise** (now an invariant in `AGENTS.md`). Pass it through unchanged.
6. **Run the stress harness** with at least 50 seeds after touching keys, versions, the journal or the lifecycle.
