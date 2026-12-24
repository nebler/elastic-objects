# Agent swarm: one board for a fleet of coding agents

`SwarmBoard` is a second object built on the elastic runtime. It holds what a fleet of parallel coding agents shares: a task list, claims, findings, heartbeats, token counts and one budget. The agents are scripts. No LLM is called.

**Result, simulated.** At 5,000 agents the elastic object finished all 15,000 tasks in 188 s and refused nothing. One plain object refused 1.27 million calls, lost track of which agents were alive, and spent its budget with 8,878 tasks done. At 500 agents or fewer the plain object is good enough: the elastic one is faster for remote reads and slower for claims. No run, in either mode, double-claimed a task or overspent.

## Run it

```sh
cd runtime  && npm ci && cd ..
cd examples && npm ci
npm test                                          # invariants; SEEDS=60 for more
npm run swarm -- --agents 50,500                  # plain and elastic, simulated
npm run swarm -- --agents 500 --watch             # progress bars as it runs
npm run swarm -- --agents 500 --claim next        # let the leader pick the task
npm run swarm -- --agents 500 --budget-share 0.5  # give it half the money it needs

npm run swarm:worker                              # local workerd on port 8820
npm run swarm:http -- --agents 50                 # in another terminal; real time
```

5,000 agents take from several minutes to half an hour, depending on what else the machine is doing.

## Methods

| method | class | why |
|---|---|---|
| `status`, `open`, `findings`, `leaderboard` | read | Slightly old is fine. The leader settles claims |
| `report` | merge | Heartbeat plus the agent's **running** token total. The counter is keyed by agent, so a lost, repeated or late report does no harm |
| `finding` | merge | A set keyed by content. Two agents with the same finding add a vote, not a duplicate |
| `reserve` | escrow | Takes the worst-case cents for a model call from this copy's share, before the call |
| `claim`, `claimNext` | exclusive | One winner. Returns a fencing number |
| `complete`, `release` | exclusive | Checked against the fencing number. Returns unspent cents to the pool |

An agent silent for 30 s loses its task. The leader sees heartbeats late, because they are merges, so the lease must be far longer than the gossip delay. The fencing number stops an evicted agent from completing a task that now belongs to someone else.

## Results in the simulator

All numbers in this section are **modelled**: virtual time, 1 ms of CPU per op, a 1 s queue limit, and the runtime's round-trip table for five regions. Both modes run the same object definition and the same agents. The plain object sits in us-east. The elastic one also pays 2 ms per storage commit, which the plain one does not.

There are three tasks per agent and 6–14 turns of about 3 s per task. 1% of tasks lose their agent partway, so most runs end by waiting out a lease. One seed per row, except where noted. Raw output is in `results/`.

### The leader picks the task (`--claim next`)

| agents | mode | time to finish | tasks done | ops/s | refused | live agents evicted | double claims | overspend | copies (peak) |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 50 | plain | 126 s | 150 / 150 | 54 | 0 | 0 | 0 | 0 | – |
| 50 | elastic | 132 s | 150 / 150 | 55 | 0 | 0 | 0 | 0 | 5 |
| 500 | plain | 166 s | 1,500 / 1,500 | 463 | 0 | 0 | 0 | 0 | – |
| 500 | elastic | 145 s | 1,500 / 1,500 | 515 | 0 | 0 | 0 | 0 | 5 |
| 1,000 | plain | 189 s | 3,000 / 3,000 | 823 | 0 | 0 | 0 | 0 | – |
| 1,000 | elastic | 176 s | 3,000 / 3,000 | 921 | 0 | 0 | 0 | 0 | 6 |
| 2,000 | plain | 280 s | 6,000 / 6,000 | 976 | 101,615 | 263 | 0 | 0 | – |
| 2,000 | elastic | 186 s | 6,000 / 6,000 | 1,780 | 0 | 0 | 0 | 0 | 7 |
| 5,000 | plain | stopped at 514 s | 8,878 / 15,000 | 899 | 1,271,575 | 14,722 | 0 | 0 | – |
| 5,000 | elastic | 188 s | 15,000 / 15,000 | 4,393 | 0 | 0 | 0 | 0 | 17 |

Median and p99 latency in ms, as an agent sees it:

| agents | mode | read | report / finding | reserve | claim / complete |
|---:|---|---:|---:|---:|---:|
| 500 | plain | 88 / 212 | 88 / 213 | 88 / 214 | 88 / 211 |
| 500 | elastic | 4 / 6 | 6 / 8 | 6 / 8 | **107 / 554** |
| 5,000 | plain | 1,087 / 1,211 | 1,087 / 1,211 | 1,086 / 1,211 | 1,085 / 1,211 |
| 5,000 | elastic | 4 / 8 | 6 / 9 | 6 / 9 | 271 / 499 |

- **The crossover is between 1,000 and 2,000 agents**, where the fleet offers more than the 1,000 ops/s one object can serve. Real tasks last longer and call the board less often, so a real fleet would cross later.
- **Below that, elastic does not finish sooner in any way that matters.** Differences of a few percent are one-seed noise. What improves is the latency of reads, reports and reservations.
- **An overloaded plain object fails badly.** It drops heartbeats, live agents look dead, their tasks go to others, and work is paid for twice. That is how the budget ran out. A better plain design would put heartbeats in their own object.

### Agents pick from the board (`--claim pick`)

Agents read `open`, choose one of eight tasks, and claim it by id.

| agents | mode | time to finish | lost claims | refused | live agents evicted |
|---:|---|---:|---:|---:|---:|
| 50 | plain / elastic | 137 / 157 s | 0% / 4% | 0 / 0 | 0 / 0 |
| 500 | plain / elastic | 174 / 162 s | 1% / 15% | 0 / 0 | 0 / 0 |
| 1,000 | plain / elastic | 201 / 176 s | 5% / 24% | 0 / 0 | 0 / 0 |
| 2,000 | plain / elastic | 270 / 161 s | 75% / 23% | 163,465 / 0 | 162 / 0 |
| 5,000 | plain / elastic | 802 / 209 s | 83% / 74% | 2,044,597 / 76,012 | 7,634 / 6 |

Regional copies are a little behind, so elastic agents lose **more** claims until the plain object saturates. At 5,000 agents the losers retried at once, and the claims alone overloaded the leader. Let the leader pick.

### Half the money

The budget covers about half the list, with `--claim pick`.

| agents | budget | spent, plain | spent, elastic | overspend |
|---:|---:|---:|---:|---:|
| 50 | $52.50 | $52.39 | $52.28 | 0 |
| 500 | $525.00 | $524.29 | $524.29 | 0 |
| 2,000 | $2,100.00 | $2,097.22 | $2,097.01 | 0 |

Splitting the budget over regions left almost nothing unspent. The price is a slow end: p99 for `reserve` rises to about 400–550 ms while copies hunt for the last cents.

## Results in local workerd

**Measured** in real time on one laptop, with real Durable Objects and RPC. Regional latency is still injected and CPU cost is still modelled. Two tasks per agent, turns of about 1.5 s, no crashes, `--claim pick`.

| agents | mode | time | tasks | refused | double claims | overspend | read p50 / p99 | claim p50 / p99 |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 50 | plain | 57 s | 100 / 100 | 0 | 0 | 0 | 84 / 215 ms | 88 / 184 ms |
| 50 | elastic | 53 s | 100 / 100 | 0 | 0 | 0 | 14 / 483 ms | 107 / 746 ms |
| 500 | plain | 202 s | 1,000 / 1,000 | 0 | 0 | 0 | host overloaded | host overloaded |
| 500 | elastic | 105 s | 1,000 / 1,000 | 0 | 0 | 0 | host overloaded | host overloaded |

Use the 500-agent rows only for the invariants. Other jobs were running (load average above 30), so the times say more about the laptop than about the design. An earlier 500-agent run was thrown away because the machine stalled for 50 s in the middle. The board's own books balanced in every run shown.

## What the tests check

`npm test` in `examples/`:

- every task is completed exactly once, in both modes;
- 10 seeds with 10% of tasks losing their agent, both claim modes, frequent copy retirement and leader moves: no double claim, no overspend, no live agent evicted, and the cents add up. This also passed on 60 seeds;
- with too small a budget, the swarm stops within it and spends most of it;
- every acknowledged token report is counted once;
- a dead agent's task is claimed again after the lease, and the old holder's `complete` is refused and refunds nothing;
- the budget holds while the leader is moved three times under load.

Double claims and overspend are computed from what the agents were told and what they spent, not from the object's state. The tests do not cover crashed nodes or lost messages; `runtime/test/` does that for the runtime itself. The agents are honest: `complete` believes the refund an agent reports, so a faulty agent could return more than it reserved and lift the cap.

## API friction

For the API reviewers, worst first.

1. **Exclusive ops have no key.** Claims on different tasks are independent, but all go through one leader. That is the ceiling here: 5,000 agents already push the claim median to 271 ms. Something like `key: (args) => args.taskId` would let the runtime split them.
2. **A large escrow take can fail while the money is there.** The leader grants at most half of the pool, and a copy asks twice. With 100 cents unspent and three copies live, `reserve({cents: 85})` from a copy answered "exhausted". On the leader alone it succeeds. Agents have to retry, or ask for less.
3. **No refund.** An escrow op can only take. Giving back unused cents, which every estimate-then-settle budget needs, goes through an exclusive op that calls `ctx.mint`. `minted` then grows for ever, and "minted equals budget" stops being a useful check.
4. **No expiring grants and no refill.** A dead agent's reservation is lost. Slot pools and tokens-per-minute limits cannot be expressed.
5. **Escrow settings know nothing about units.** `minChunk: 4` suits tickets and is less than one reservation in cents. It is also set per host and not in the object, so the author of `SwarmBoard` cannot ship the right value (`config.ts`).
6. **One pool per object.** Dollars and sandbox slots, or a budget per team, need separate objects.
7. **The leader moves when it should not.** With agents spread over five regions it moved 8–16 times per run at up to 2,000 agents, for example to São Paulo, which has 10% of them. In the `pick` runs the claim median was 137 ms at 50 agents and 130 ms at 500. With the leader pinned to us-east it was 88 and 92 ms. The policy looks at a short window of a low, noisy rate. An object cannot ask for a fixed leader; `leaderMinOpsPerSec: 1e9` in the host config does it by accident.
8. **Lattice helpers are missing.** I wrote these by hand: a per-key register where the highest version wins, a map of maps, a write-once value, and a max of a number. A set of small lattices that compose (`{ slots: mapOf(maxBy("rev")), findings: mapOf(mapOf(set())) }`) would remove the hand-written `join`, every `...empty()`, and the aliasing mistake below.
9. **Aliasing is easy to get wrong.** The natural nested join, `a[k] = b[k]`, shares an inner map between a copy's state and its unsent buffer. Only `lib/classify.ts` catches that.
10. **Nothing is typed at the call site.** `client.call(region, op, args)` takes any string and returns `unknown`. A method's argument type has to be written inside the definition and again at the caller. On Durable Object stubs, `Outcome`'s `unknown` makes TypeScript give up ("type instantiation is excessively deep"), hence the `any` in `worker/index.ts`.
11. **Results have two shapes.** Exclusive ops return `{ result, seq }`; the others return the value.
12. **Merges return nothing.** `finding` cannot say "you are the first to report this", even as a hint from the local copy.
13. **No room for derived data.** Anything computed from the state is recomputed per call or must itself be a lattice. `claimNext` scans the task list, and `order` exists only so that `status` need not count keys. The virtual CPU charges a flat 1 ms, so it hides that cost.
14. **No comparison mode.** `plain.ts` reimplements dispatch to run the same definition on one node. The runtime could offer that.
15. **`audit()` is not a snapshot** (`REVIEW.md`, finding 11). Straight after a run the cents can look short while a copy is handing tokens back. The simulator driver waits 15 s first.

## Files

- `swarm-board.ts`: the object
- `agents.ts`: the scripted agents and the record the invariants are checked against
- `plain.ts`: the same definition on one node
- `sim.ts`, `run.ts`: simulator driver and command line
- `worker/`, `run-http.ts`: local workerd
- `audit.ts`: checks the board's own books
- `../lib/classify.ts`: property tests that suggest a class for each method; `npm run classify`
