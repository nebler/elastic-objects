# Assets

State on 2026-12-25. Ordered by how much each one adds to credibility with a sceptical senior engineer.

| # | Asset | State | Blocks | What is missing |
|---|---|---|---|---|
| 1 | **A run on deployed Durable Objects** in at least three regions: raw data, faults, the bill | **Does not exist** | Public launch | A paid account and the owner's permission. A day-long ticket sale with crashes, as round 3 proposes. See `plan/deployment.md` when it exists |
| 2 | **A benchmark against the simple designs**: one central counter, a fixed split, a lease library (ThrottleKit), this | **Does not exist** on 2026-12-25; another agent is working on one | Any claim of "better"; notes 4 and 7 | Same trace, same durability, the losses shown too. See `plan/benchmark.md` when it exists |
| 3 | **A licence** | **Missing.** GitHub shows none. `runtime/` and `adapters/rivet/` say MIT in `package.json`, and there is no licence file | Soft launch | The owner's decision, and one file. Without it nobody may legally reuse the code |
| 4 | **A README that a stranger can trust** | Proposed: [`proposed/README.md`](proposed/README.md). The present one breaks four of our own rules ([`claims.md`](claims.md)) | Soft launch | Owner applies it |
| 5 | **A quick start that runs** | **Works.** From a clean export of `HEAD` on 2026-12-25: `npm ci` took 15 s and the test 5 s on the owner's laptop, with Node 24. `node_modules` takes about 310 MB | – | Try it once on Linux. The clone is about 28 MB of history |
| 6 | **CI** that runs typecheck and tests on a clean machine | **Missing.** There is no `.github/` folder. "The tests pass" rests on one laptop | Public launch | One workflow for `runtime/` and `examples/`. Workerd tests can miss a count on a busy machine |
| 7 | **One outside reviewer** | None. All reviewers were agents | Public launch | The soft launch is how we get one |
| 8 | **The docs site, live** | Written, 20 chapters. Not deployed: the configured GitHub Pages address returned 404 | Soft launch | Enable Pages. Check chapter 19 for the LiteLLM point noted in `claims.md`. Then set the repository's homepage |
| 9 | **The bug, replayable** | Tests exist. No page or script shows the failure itself, because the code is fixed | Improves the post most for its cost | A small script or site figure with the broken rule: ten tickets, one lost reply, one ticket sold twice |
| 10 | **The long post** | Draft, [`post-long.md`](post-long.md) | Public launch | The owner's rewrite and fresh numbers |
| 11 | **20-second clip** | Does not exist | – | The lost reply only: ticket leaves Berlin, reply is lost, ticket is in two places, sold twice; then the fix. Silent, with "simulated" on screen. It should show the bug and not the crowd |
| 12 | **The 80-second film** | Directed (`demo/film/DIRECTION.md`), sources in `cut-a` and `cut-b`, not rendered | – | It ends on 3,000 against 675, which is a number with modelled capacity. The planned credit "CPU and distance modelled" must stay readable for its full time. A polished film may hurt with this audience. Do not wait for it |
| 13 | **The 90-second showcase video** | Exists: `demo/showcase/story.mp4` | – | Older build. Fine in a talk, with its disclosure |
| 14 | **npm package** | Not published. Ships TypeScript source | – | Not before the name is settled |

## Hygiene, before anyone is invited

- [ ] A licence file, and a decision about the third-party code under `experiments/`.
- [ ] A note at the top of `experiments/limits/RESULTS.md`: which findings are fixed since (refunds, several pools, the idle cost, bugs B1 to B13).
- [ ] Correct `SYNTHESIS.md`: "bounded staleness" and the 30% rule.
- [ ] Add ElasticRMI to `research/landscape.md` ([`naming.md`](naming.md)).
- [ ] Commit emails are public in the Git history. Decide whether that is fine.
- [ ] `SECURITY.md` or one line in the README: where to report a problem privately.
- [ ] Topics and homepage on GitHub ([`proposed/repo-description.md`](proposed/repo-description.md)).

## What a visitor sees in the first screen

The proposed README changes the order:

| Now | Proposed |
|---|---|
| "A proposed third serverless primitive" | What it is in one sentence, then what it is not: not deployed, no failover, no users |
| The three method classes | The problem and the share idea, in a table of ten tickets |
| Code that promises "never oversold" | A command that runs in under a minute |
| "The ideas come from Blood" | "What broke", with links to each round |
| A list of folders | When not to use it, then the evidence table, and folders last |
