# Can the class of a method be derived?

For every method of every elastic object in this repository: may it run at any copy (`merge`), or must the leader order it (`exclusive`)? This directory works that out from the code, twice, and compares it with the label that the author chose. The answer is in [`plan/conflict-table.md`](../../plan/conflict-table.md).

Everything here is **counted** or **simulated**. Nothing was deployed. No number is a wall-clock time.

## Run it

Node 24. `runtime/`, `examples/` and `products/allowance/` are imported as source and need no install.

```sh
npm ci
npm run typecheck
npm test                    # about a minute on a busy laptop
npm run table               # results/methods.csv, conflicts.csv, judgement.csv, summary.json
npm run solve               # results/solver.csv
npm run check-encoding      # results/encoding-check.csv
npm run latency             # results/latency.csv
npx tsx src/one.ts Poll     # the table of one object, with the shortest failing calls
npx tsx src/repro-overrun.ts    # the one real mistake, on the runtime's simulator
npx tsx src/z3-stability.ts     # does the solver ever change its mind? GC=1 for the package as it comes
```

`table` uses three processes, `check-encoding` four. `check-encoding` and `solve` need about 200 MB per process.

## The table by testing

`src/bench.ts` runs a method with every handle at any copy, whatever its label says. (`explore` in the runtime trusts the label, so it never tries two exclusives apart.) It uses the runtime's own fields and joins.

`src/derive.ts` walks the states that short runs reach, over small pools of arguments (`src/subjects.ts`). At each state it runs every two calls **apart** (neither copy hears the other) and in both orders. Two calls conflict if, run apart, they can

| kind | meaning |
|---|---|
| `split` | leave copies that differ for ever: two writes with the same revision |
| `lost` | leave a state that no order of the calls gives |
| `rule` | break the object's rule although every order keeps it |

Then one copy runs one or two calls ahead, in the ways that the labels found so far allow. A method in a conflict must be exclusive. One that never writes is a read. The rest are merges.

Three findings do not decide the class: an **answer** that no order gives, a state that is right for some order but not for the **real-time** order, and two orders that **differ**. The first two are in `judgement.csv`.

- A call that leaves no trace may be left out of an order. A quantity may say "none left" while new units are on their way, which the runtime documents.
- Which method to make exclusive is unique for pairs. For longer runs it is not; the tool raises as few methods as it can.
- **Five objects are too large to walk to the end** (`notExhaustive` in `summary.json`), and the longer runs are sampled. "No conflict" means none found.
- A state that short runs miss has to be given by hand (`from`). Without the one for the allowance, `forget` came out as a merge.

## The solver

| file | what | lines without blanks |
|---|---|---|
| `src/smt/fields.ts` | the runtime's fields and joins, once for all objects | 107 |
| `src/smt/ask.ts` | the questions, once for all objects | 118 |
| `src/smt/objects.ts` | four objects by hand | 8 to 48 each |
| `src/check.ts` | is the encoding the same program as the code? | 7 to 26 for each object |

- `unsat` holds for every state that has the rule and a `shape` that I wrote down, and for all arguments. The solver checked that every method keeps both.
- The board has exactly three tasks. Texts are numbers. Task areas are left out.
- `check-encoding` runs random calls in the code and in the encoding: one call, two apart, two against one. State, joined state and answers must be equal. Then it plants mistakes in the encoding, and each must be noticed.
- **The solver package misbehaved twice** in default mode: a crash in its memory, and one wrong answer about plain numbers. I could not make either happen again on demand, also not with garbage collection forced. My guess is that it frees terms while its thread is working. Here nothing is freed, and `solve` asks everything twice and stops if the answers differ.

## What is covered

35 objects with 121 methods: `runtime/examples`, `examples/agent-swarm`, `products/allowance` (with and without a refill, counted once), its two baselines, `experiments/atlas/objects`, `experiments/allowance-bench`, `deploy/worker`, `site/src/snippets`, and two objects from `reviews/round2`. Three small ones are copied in `src/copied.ts`, because loading their files starts a benchmark or needs a build. The three ticket sales are the same code.

Left out: the objects inside `runtime/test` and `reviews/round2-astra` (not exported; made to test the runtime), the stress object (numbers its own runs, so no two orders are ever equal), `reviews/api-sketch` (types only), and `experiments/ownership` (not made with `defineElastic`).
