# The vault failover protocol as a Blood model

One model of the design in [`plan/failover.md`](../../plan/failover.md), explored with Blood's `verify` package, and two reproductions on the real patched core. The findings are in [`plan/blood-failover.md`](../../plan/blood-failover.md). Nothing here changes `runtime/` or `experiments/failover/`.

## Run it

You need the Blood 0.0.22 compiler. [`experiments/blood-verify/README.md`](../blood-verify/README.md) says how to install it. The first build downloads the `verify` package.

| Command | What it does | Time here |
|---|---|---|
| `./build.sh` | Builds the explorer | 5 s |
| `./run.sh design` | The protocol without the end of a life. Must be proved | 1 min |
| `./run.sh holes` | What must fail, with the shortest traces | 15 s |
| `./run.sh fix`, `fix-large`, `bounded` | The proposed fence: worlds that finish, one large one, and three that do not finish | 1 to 2 min each |
| `./run.sh defects` | 25 planted defects, and `SaysNo`, which is in the patch | 15 s |
| `./check.sh SCENARIO [BUG] [FENCE]` | One run. `MAX` is the state limit, `FOLD=0` numbers the vaults in traces | |
| `../failover/node_modules/.bin/tsx repro/repro.mts` | The real code. First `npm ci && npm run setup` in `experiments/failover` | 5 s |

Run one at a time: the largest needs about 3 GB. `check.sh` stops its own process above `CAP_MB` (3,000; `run.sh` sets 3,700).

## Files

| File | What it is |
|---|---|
| `src/vault.blood` | Ballots, their order, and tables of rows |
| `src/failover_model.blood` | The world, every step, the planted defects and the invariants (`broken_by`) |
| `src/main.blood` | The scenarios and the report |
| `repro/repro.mts` | Two counterexamples on the patched TypeScript core |
| `results/` | Output of the commands above |

## How the model works

- **Messages are not stored.** What was sent can arrive now, later, twice or never. A cut region is a region whose messages do not arrive yet.
- **A crash with a restart is `Ask`:** the process forgets everything and runs for election again. Its old messages may still arrive.
- **There is no clock.** One rule stands for the bound on clock rates: a vault's lease ends only after the leader has stopped counting on it.
- **A table is a list of rows**, so units, keys and marks are computed from it, as a restarted leader does.
- **The three vaults are alike**, so states that differ only in their order are one state. I fold them inside the step, because `verify` limits its own folding to 32,768 states. In a folded trace a vault can change its number. `FOLD=0` avoids that.

Reading a trace: leader 0 leads at the start, leader 1 is its successor, and leader 2 is a third one or the leader of the new life. `WriteArrives { 0: 1, 1: 0, 2: 2 }` means that leader 1's message reaches vault 0, which then has 2 rows.

## Results

Measured on 2026-12-25 with Blood 0.0.22 on a shared laptop. State counts repeat exactly. "Proved" means that every reachable state of that small world is fine, and nothing about larger ones.

**The protocol without the end of a life: no violation.**

| Scenario | Bounds | States | Depth |
|---|---|---|---|
| `writes2` | 2 leaders, the first may restart, 2 calls | 54,405 | 23 |
| `writes2x3` | The same with 3 calls | 864,006 | 25 |
| `returns` | Both leaders may restart, 2 calls | 939,225 | 30 |
| `writes3x2` | 3 generations, 2 calls | 105,926 | 24 |
| `ballots4` | 3 generations, the last may restart, 2 calls | 1,986,483 | 31 |
| `rivals2` | 2 candidates with one generation number, 2 calls | 11,817 | 17 |
| `reads2` | Leases, reads, 2 leaders, one restart, 1 call | 45,105 | 27 |
| `units2` | 2 units, one copy, 2 borrows, a return, 1 sale at the leader | 676,177 | 31 |
| `mark2` | A hold, a "sent" mark, one provider call, one restart | 221,236 | 28 |
| `reset`, no fence, writes only | 2 leaders and a new life, 1 call | 873,788 | 30 |

**The proposed fence (`CensusFirst`).**

| Scenario | States | Depth | Verdict |
|---|---|---|---|
| `destroy`: 2 leaders, 1 call | 192,981 | 24 | Proved |
| `destroy-reads`: leases | 142,518 | 26 | Proved |
| `destroy-copy`: a copy that serves by itself | 405,614 | 27 | Proved |
| `reset`: 2 leaders and a new life, 1 call | 3,236,014 | 32 | Proved |
| `create` after `destroy`, 1 call | 5,207,792 | 33 | Proved |
| `reset-copy2`, `reset-reads2`: no takeover before the reset | 26,702; 78,197 | 26 | Proved |
| `destroy-all`, `reset-copy`, `reset-reads`: with a takeover | 2,500,000 each | 17, 22, 23 | **Stopped at the limit, no violation so far** |

**Planted defects: 25 of 25 found**, in 5 to 17 steps. In the first round it was 23 of 25. Both misses were faults of mine: the check for units counted a returned unit that nobody remembered any more, and `TrustsOld` needs four ballots, which no scenario had. `results/defects.txt` has every trace.
