# The protocol as Blood models

Four small models of the protocol, checked by Blood's own [`verify`](https://github.com/anomalyco/blood/tree/v0.0.22/pkg/verify) package; the same rules compiled to wasm as a judge of the TypeScript runtime; and the method classes as Blood types. What it means for the project is in [`plan/blood.md`](../../plan/blood.md).

Nothing here is used by `runtime/`, and nothing in `runtime/` was changed for it.

## Run it

You need the Blood 0.0.22 compiler in the git-ignored `blood-src-download/`:

```sh
mkdir -p blood-src-download/toolchain/toolchains/v0.0.22 && cd blood-src-download
gh release download v0.0.22 -R anomalyco/blood -p 'blood-0.0.22-macos-arm64.tar.gz' -p SHA256SUMS.txt
grep macos-arm64 SHA256SUMS.txt | shasum -a 256 -c
tar xzf blood-0.0.22-macos-arm64.tar.gz -C toolchain/toolchains/v0.0.22
```

| Command | What it does | Time here |
|---|---|---|
| `./run.sh` | Explores every model, and prints the shortest failing schedule of each seeded defect | 1 to 3 min, 1.3 GB |
| `. ./env.sh && $BLOOD test --release` | The same as five tests, with the expected reason of each failure | 30 s |
| `SEEDS=5 ./conform.sh` | The TypeScript runtime against `oracle.wasm`. Needs `npm ci` in `runtime/` | 25 s |
| `./types.sh` | Two files must compile, eight must be refused | 1 min |
| `./build-oracle.sh` | Rebuilds `oracle.wasm`. Needs LLVM with wasm32, and `wasm-ld` | 10 s |

`env.sh` keeps every cache in `./.blood`. The first run downloads `verify` from the v0.0.22 tag. Times are from a busy laptop.

## Files

| File | What it is |
|---|---|
| `src/quantity.blood` | The rules for units, without a network: sell, return, apply, grant, adopt, forget. The explorer and the oracle both use it |
| `src/quantity_model.blood` | Those rules over a network that loses, delays and reorders, with copies that crash and retire |
| `src/compaction_model.blood` | A counter whose finished writers are folded into one number |
| `src/handoff_model.blood` | Two leader moves in one epoch, which may end at any time |
| `src/keys_model.blood` | One call with a key, repeated after an ambiguous failure |
| `src/oracle.blood`, `conform.test.ts` | The judge, and the recorder that feeds it |
| `types/` | Read, merge and exclusive as services, handles and a linear value |

## Results

Measured on 2026-12-25 with Blood 0.0.22 on an Apple laptop at a load average of about 28. State counts are the same in every run; times are not.

**Exhaustive, within the bounds.** "Proved" means every reachable state of that finite model. It says nothing about larger worlds.

| Model | Bounds | States | Edges | Depth | Verdict |
|---|---|---|---|---|---|
| Quantity | 1 copy, 2 units, 2 borrows, 2 returns, 2 faults | 108,940 | 546,909 | 27 | Proved |
| Quantity | 2 copies, 2 units, 1 borrow and 1 return each, no fault | 346,304 | 1,879,636 | 27 | Proved |
| Quantity | The same with 1 fault, but the leader never asks for units back | 227,040 | 1,092,612 | 26 | Proved |
| Quantity | The same with 1 fault, and the leader asks | 400,000 | 1,892,356 | 13 | **Stopped at the limit** |
| Compaction | 2 copies, 1 add each, 1 fault | 400,866 | 2,106,228 | 29 | Proved |
| Compaction | 2 copies, 2 adds each, 1 fault | 1,500,000 | 6,113,977 | 16 | **Stopped at the limit** |
| Handoff | 3 generations, 3 calls, 4 faults | 1,328,871 | 6,403,682 | 27 | Proved |
| Keys | 2 copies, 4 repeats, 4 faults | 58,600 | 335,043 | 21 | Proved |

**Sampled.** 20,000 random schedules with 3 copies, 12 units and 4 faults: no violation. This is weak evidence. The same 20,000 schedules also miss `ForgetFloor`, which the exhaustive search finds.

**Seeded defects: 20 of 20 found**, each by the invariant that it should break. Steps are the length of the shortest schedule.

| Defect | Where it is recorded | Steps |
|---|---|---|
| `PutBack`: returned units go back into the share after a lost reply | `REVIEW.md`, finding 1 | 6 |
| `ForgetFloor`: the leader forgets which returns it applied | `REVIEW.md`, P1 follow-up | 11 |
| `LateRelease`: a `release` reply after the copy has drained | `REVIEW.md`, P1 follow-up | 9 |
| `GrantTwice`: a repeated borrow is granted again | `REVIEW.md`, P1 follow-up | 5 |
| `NoHarden`, `LoseGrant` | Removed mechanisms of `copy.ts` and `leader.ts` | 6, 6 |
| `LateGossip`: a message of a finished copy still counts | `reviews/round3.md`, section 5 | 9 for units, 8 for a counter |
| `LateReport`: a report is counted twice after a compaction | `reviews/round3.md`, finding 1 | 8 |
| `JoinCompacted`: compaction without a new log | `reviews/round3.md`, section 5 | 9 |
| `Increment`: a delta says +1 | `AGENTS.md`, invariant 4 | 6 |
| `MoveAfterRetire` | `REVIEW.md`, finding 3 | 6 |
| `ReopenGate` | `REVIEW.md`, finding 5 | 5 |
| `LateRevives` | `REVIEW.md`, P1 follow-up | 11 |
| `TrimmedTail` | `REVIEW.md`, finding 6 | 6 |
| `YoungEviction`, `RestartForgets` | `reviews/round3.md`, section 5; `REVIEW.md`, round 2 | 9, 9 |
| `NoFence`, `RepeatIsFirst`, `NoRecheck` | Removed mechanisms; `AGENTS.md`, invariant 5 | 8, 3, 8 |

**Conformance.** 40 simulated sales, with 15% of gossip, borrow and release messages lost, copies that retire and two leader moves each: the oracle accepted all 10,986 steps. When the runtime is patched to put returned units back (finding 1), it objects in 26 of the 40; in 20 a ticket was really sold twice. Changing one bit of any recorded pool is rejected. The runtime was commit `322d6dd`.

## What this does not show

- **I knew the defects when I wrote the models.** That the explorer finds a mechanism's absence shows that the mechanism matters and that the invariant is awake. It does not show that it would have found the bug before a person thought of the event that triggers it.
- **The models are smaller than the code.** Not modelled: a leader that crashes with its bank half written, leases, versions and upgrades, `put`, several quantities in one borrow, time, and a copy that fetches state before it serves after a restart (the model lets it serve at once, which allows more).
- **The four models are separate.** A defect that needs a leader move during a compaction is outside all of them.
- **The oracle judges quantities only**, for up to 64 units, without crashes. A sale that a crash undoes before it reaches the disk would look like a forbidden step.
- **Grants, arrivals and acknowledgements are noticed one step late**, so their own state is compared at the next recorded step.
- `LateGossip` and `LateRelease` first failed for a reason that was an artefact of how I had seeded them. Both now fail because a unit enters a pool that already has it.
