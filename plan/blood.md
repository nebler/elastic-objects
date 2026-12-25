# Blood: what it gives this project

Written 2026-12-25. Everything called *real* ran here with Blood 0.0.22 (tag commit `0d07ddc`). I also read the source at `e6d1ad9` (24 December). Everything called *proposed* does not exist. The code is in [`experiments/blood-verify/`](../experiments/blood-verify/README.md).

## Verdict

**Blood's model checker is a real advantage, today. Blood as the language of the objects is a nice-to-have.**

- **The checker earned its place.** In round 3 we broke six mechanisms, and the random stress harness missed four of them after 24 to 60 seeds each. The Blood models cover three of those four, and find each in under a second, with a schedule of 8 or 9 steps. (The fourth, units of a removed quantity, is not modelled.)
- **It is an advantage over our own harness, not over every tool.** TLA+ or a hand-written search in TypeScript could find the same schedules. What Blood adds is that the explored rules are ordinary code. The file that the explorer checks is also the 16.6 KB wasm module that judges the TypeScript runtime.
- **The types add less.** Typed TypeScript handles already refuse the commonest mistakes. Blood adds hidden clocks, forgotten units and decisions from old data. It does not know whether a merge is right.
- **Do not port the runtime.** Blood is pre-alpha, and `pkg/verify` moves quickly: `conc.blood`, its scheduler for interleavings, is in 0.0.22 and gone from the source a day later.

## What is real today

### 1. Exploring the protocol

`verify.Model` asks for the first states, the possible actions, a pure step and the invariants. `try_explore` then visits every reachable state, breadth first, so the first failure comes with a shortest schedule.

| Invariant | Largest world checked completely | States |
|---|---|---|
| No unit in two places, none lost | 1 copy with 2 faults; 2 copies with 1 fault, if the leader never asks for units back | 108,940; 227,040 |
| No writer counted twice after a compaction | 2 copies, 1 add each, 1 fault | 400,866 |
| One live leader, none after its epoch, no call lost | 3 generations, 3 calls, 4 faults | 1,328,871 |
| A call with a key runs at most once | 2 copies, 4 repeats, 4 faults | 58,600 |

**It found all 20 seeded defects**, including finding 1 of `REVIEW.md` (6 steps) and the double count of round 3 (8 steps). It found nothing wrong with today's protocol within these bounds.

The schedule for finding 1, as the explorer prints it:

```
Borrow, BorrowArrives, LoanArrives, GossipBack, GossipArrives, GossipTimeout
```

**Out of reach.** Two copies, a fault and a leader that asks for units back did not finish within 400,000 states. Three copies are only sampled, and sampling is weak: 20,000 random schedules missed a defect that the complete search finds in 11 steps. Symmetry folding would help, but `verify` stops folded searches at 32,768 concrete states.

**The caveat that matters most:** I knew the defects when I wrote the models. This shows that the net has no hole where we already fell. It does not show what else would fall through.

### 2. Judging the TypeScript runtime

Real, and the most useful result. `conform.test.ts` runs the real `Copy` and `Leader` in the simulator, records each step that moves units, and passes the trace to `oracle.wasm`. The module replays it through the explored rules, and compares pool, share, sequence numbers and return queue.

| | Seeds | Result |
|---|---|---|
| Runtime at `322d6dd` | 40, simulated, 15% of three kinds of message lost | All 10,986 steps accepted |
| The same, patched to put returned units back | 40 | Rejected in 26. A ticket was really sold twice in 20 |

The oracle objects to the first forbidden step, so it also rejects runs in which no duplicate was sold. Limits: quantities only, 64 units, no crashes. It is a check of recorded runs, not a proof that the TypeScript refines the model.

### 3. The method classes as types

Real: a library of 70 lines ([`types/classes.blood`](../experiments/blood-verify/types/classes.blood)). An exclusive method says `needs { Coordinate }`, and a copy has no provider. The smallest example that is refused:

```blood
fn reprice(mut s: Sale) -> bool needs { Coordinate } { s.set_price(900) > 0 }
pub fn on_a_copy(mut s: Sale) -> bool { reprice(mut s) }
```

```
rejected service_wiring: this call needs `elastic.classes.Coordinate`, which the
enclosing definition does not hold — write `needs { elastic.classes.Coordinate }`
on it, or provide it at the root
```

(Names are shortened in the source above, and the message is wrapped.) And one that compiles:

```blood
pub fn buy(mut m: Merge) -> bool {
    let .Some(ticket) = m.take(1) else { return false }
    m.sell(move ticket)
    true
}
```

| Mistake | Blood says | In our TypeScript API |
|---|---|---|
| A merge that needs the leader | `service_wiring` | Refused by the types |
| A read that writes | `cannot_mutate_immutable_borrow` | Refused by the types |
| A merge that sets a value | `sealed_field_write` | Refused by the types |
| A clock inside a method | `service_wiring` | Compiles |
| Units taken, then forgotten | `linear_not_consumed` | Compiles |
| A unit sold and also put back | `use_after_move` | Compiles |
| A decision from data that may be old | `service_wiring`, until the method says `needs { Stale }` | Compiles; "look for `peek`" is advice |
| **A merge whose rule is broken by two copies** | **Compiles** | Compiles; `explore` can find it |
| **A method that provides its own `Coordinate`** | **Compiles** | – |

The last row is a hole. A service is an open interface, so anybody can write a layer for it. Blood's style guide plans `@sealed` services, which would close it. Until then, a handle that only the library can make does the same job.

The TypeScript column comes from the API and `AGENTS.md`. I did not compile a matching case for each row.

### 4. Read, not run

- `Tasks.Deterministic` with `SimClock` gives virtual time and repeatable tests, in the VM engine only. The guide says that native deterministic forks run inline, so a race can end differently.
- `type Percent = u64 where self <= 100` is documented as a check that traps while running. I found no static refinement proofs that would help with quantities.
- The wasm target has one thread, and `PoolTasks` runs inline. That suits a kernel or an oracle.
- [PR 3350](https://github.com/anomalyco/blood/pull/3350) checks `Channel`, `Atomic`, `Mutex`, `Semaphore`, `Latch` and `SingleFlight` against sequential models, on real threads: 11 tests, 14 broken histories that must be rejected, no bug found. It says itself that few calls overlapped in some runs. It is in the source but not in 0.0.22. I started its tests here with the 0.0.22 compiler, with a limit of 100 s, and got no result.

## What it would take

**A library (possible now, about two weeks of work, my estimate).**

1. One schema of fields that generates both the Blood kernel and the TypeScript side, so that a method can be written in Blood and run in the Durable Object.
2. Handles for each field type, not only a counter and a quantity.
3. The models joined: a leader move during a compaction and a return.
4. A trace format that records commits, so that the oracle can follow crashes. It should then run in `runtime/`'s own tests.

**From the Blood side.**

| Need | Status |
|---|---|
| Sealed services | Planned in Blood's style guide |
| Larger folded searches, or partial-order reduction for `Model` | Not there |
| A helper to check a recorded trace against a `Model` | I wrote the loop by hand; `replay_trace` replays the package's own witnesses |
| `elastic object`, with the class of each method inferred | Proposed by us. Not needed: the library above does most of it |
| Proof that a merge commutes, or resumable continuations | Not there, and no plan seen |

**Next here:** put `blood test` and `conform.sh` in CI, and extend the model before each protocol change. The failover work changes who may lead, so it is the first candidate. Update the site's Blood chapter, which still calls the classes and the model proposals.

## Draft for the Blood maintainers

*Not sent. The repository has issues but no discussions, welcomes ideas and does not take outside pull requests. The owner should rewrite it in their own words. The links work once `experiments/blood-verify/` is pushed.*

> **Idea: check recorded traces of a foreign program against a `verify.Model`**
>
> I build a research prototype in TypeScript: one stateful object, copied across regions, that sells from shares of a stock. Reviews found bugs such as a returned ticket that was sold twice after a lost reply. Our random simulator missed several mechanisms when we broke them on purpose.
>
> I wrote the protocol as four `verify.Model`s. `try_explore` found all 20 defects that I seeded, about half of them real ones from our history, in schedules of 3 to 11 steps. I knew the bugs, so this is a regression net and not a discovery.
>
> Then I compiled the same transition functions to a 16.6 KB wasm module and fed it traces of the TypeScript runtime. It accepted 40 correct runs, and rejected 26 of 40 with the old bug put back.
>
> `Spec.conform` drives a `Sut` that lives in Blood. My system does not, so I wrote the replay loop by hand.
>
> **Would a small `Spec.accepts(trace)` fit `pkg/verify`?** It would take actions and observed states, and return a `Proof` that names the first step that is not allowed.
>
> One more question: are `@sealed` services still planned? With them, "only the leader may do this" would hold as a type.
>
> Demo: `experiments/blood-verify` in github.com/nebler/elastic-objects. `./run.sh`, then `./conform.sh`.
