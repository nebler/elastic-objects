# Is the vault failover safe to merge? A model check

Written 2026-12-25. Model, traces and commands: [`experiments/blood-failover/`](../experiments/blood-failover/README.md). State counts are measured, on small worlds. The two reproductions are simulated, on the real patched core. Nothing was deployed.

## Verdict

**The core design held. The patch is not ready to merge.** Takeover was correct in every small world that I could search completely. But:

1. **The patch can tell a caller "your call did not run" about a call that ran.** This is new. Reproduced on the real code: the caller repeats the call as allowed, and it is applied twice.
2. **The known hole is real, and the planned fix does not close it.** Writing the epoch to a majority of vaults stops writes. It does not stop reads under a lease, or copies.
3. **One assumption is missing in the design:** two processes of one leader object must never run at once.

## What was checked

| Property | Largest complete search | Result |
|---|---|---|
| No row is committed by a leader whose successor lacks it | 1,986,483 states (4 ballots, 2 calls) | Holds |
| No acknowledged call is lost; no keyed call is applied twice | The same | Holds |
| Every unit is in exactly one place | 676,177 (2 units, 1 copy, 2 borrows, 1 return) | Holds |
| No read or refusal misses an acknowledged call | 45,105 (1 call, 1 restart) | Holds, if finding 3 is excluded |
| After `destroy` or `reset` has returned, no unnamed node serves | Below | **Fails** |

**One property was too strict, and I changed it.** I first asked that an old leader commits *nothing* once its successor is elected. That fails in 7 steps, and harmlessly: its last confirmation arrives late, and the successor has already read that row. L3 in the design needs the same wording.

## Counterexamples

**1. "Did not run", but it did (9 steps in the model; in the patch).** Leader A writes a row, and one vault takes it. B is elected with the help of that vault, so B has the row and commits it. A is refused. Its error `Superseded` has `ran: "no"` by default (`quorum.ts:21`, `errors.ts:50`). The journal puts that text in its own error (`journal.ts:185`), the host aborts with it (`do.ts:116`), and the client reads "no" back out of it (`errors.ts:61`). This breaks invariant 9. The random tests cannot see it, because the simulator tells callers only "crashed" (`sim.ts:245`). With the host's message passed on, the caller got `ran: "no"`, and the repeated call was applied twice. I did not run it on workerd.

**2. The known hole: an object lives on after `destroy` (10 steps).** B takes over from A. The directory has not heard of B. `destroy` asks A, gets no answer, and returns with A as `silent`. A new call reaches B and is acknowledged. On the real code, with the directory's region cut off right after `destroy`, 38 calls were acknowledged during the 20 s that I watched, by a leader that was never named. With the directory reachable I saw none.

**3. The planned fix (step 5) is not enough.**
- *Reads (15 steps):* B took over and has a lease. `destroy` fences two vaults and returns. B still answers reads, for up to 2.7 s.
- *Copies (8 steps):* a leader started a copy that the directory does not know. After the fence the copy still serves, and nobody was told. The contract allows this only for a copy started "in the last moment".
- *Waiting for the leases* closes the first and not the second.

**4. Two processes of one leader (11 steps).** A vault makes only *other* names wait for a lease (`vault.ts:157`). If the host starts leader A again while the old process still handles an event, the new one is elected at once and takes a write, and the old one answers a read without it. If the vault also waits for a former process of the same name, the model is clean. The price is up to 3 s after a leader crash.

## A fix that passes

**`destroy` and `reset` hold a census first.**

1. The directory records the new epoch, then asks the vaults. Each promises the new epoch and shows its newest ballot and table.
2. With two answers, the directory knows the newest leader and every copy whose start was committed.
3. It asks them to stop, and lists as `silent` those that do not answer.
4. Only then may the new life's leader start. If it starts earlier, it overwrites the tables that name the old copies (16 steps).

Proved for `destroy` (405,614 states with a copy), `reset` (3,236,014) and `create` after `destroy` (5,207,792). **Not finished:** a takeover before a `reset` with copies or with reads, and `destroy` with everything at once. No violation in 2.5 million states each.

**One sentence of the contract still fails (14 steps).** "Once `destroy` has returned, no call is answered any more" is not true for an answer that was already on its way. The call ran before the end. I suggest "no call that starts after `destroy` has returned".

## How much a clean result is worth

**The checker found all 25 planted defects**, in 5 to 17 steps. The first round found 23; both misses were faults in my checks or bounds, now corrected. I chose the defects myself, so this does not show that nothing else is wrong.

## The "call was sent" mark

The rule: commit the mark in the vaults, then send the call. When a hold expires, charge it in full only if it is marked; otherwise give it back. The provider never billed a call whose money was given back, also across takeovers and a restart (221,236 states). Sending early, marking late and always refunding all fail. A gateway that dies between mark and call is still charged in full.

## Where the model differs from the patch

| Patch | Model | Consequence |
|---|---|---|
| Trial round, courtesy between candidates, sleep | Left out; more schedules allowed | **Liveness is not checked** |
| Clocks at rates within 5% | A vault's lease outlasts the leader's count | The arithmetic is not checked |
| `sync` may send the new table under an old ballot after a failed message (`quorum.ts:319`) | Added as `StaleSync` | No harm in 1,049,090 states, but it breaks a step of L2 |
| Journal with checkpoints and a ring | At most 5 rows; messages of one earlier ballot per leader | Reused slots and older messages are not checked |
| Copies crash and retire | One copy that does not crash | Only covered apart, in `blood-verify` |
| `witnessCopies`, planned moves, key ages, mixed versions, five vaults | Left out | **Not checked** |

The patch answers "no" after `Superseded`; the model answers "unknown" unless told otherwise. I compared by reading. No recorded run was replayed against the model.

## Before the merge

1. Give `Superseded`, and every failure of a journal write, `ran: "unknown"`. Do not let the journal's error carry an inner code. Make the simulator pass the host's error text on.
2. Build the census for `destroy` and `reset`, in the order above.
3. The fence needs a ballot *below* the new leader's generation. Otherwise `outranks` can refuse the new leader for ever.
4. The fence must also clear `leased`. Otherwise the vaults keep holding elections for the dead epoch (`vault.ts:259`; by reading).
5. Let a vault wait for a lease of the same name too, or write down the assumption and prove it on the host.
6. In `sync`, compare the ballot again after a failed message.
7. Correct L3, L7 and the contract's sentence about `destroy`.
8. Merge by hand: against today's `runtime/src`, one hunk each fails in `copy.ts`, `leader.ts` and `sim.ts`. The plan says two.
9. Add takeover during `destroy` and `reset` to the stress harness; replay recorded runs against this model.

If the home region dies during a `reset`, no vault can start the new leader (by reading). The object is down until that region returns.
