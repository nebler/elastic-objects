# Site review R2

Scope: everything under `site/`, checked against the repo after the runtime code review (`../REVIEW.md`). Date
2026-12-24.

## What I checked

**Numbers and claims.** I read all 12 chapters, the landing page and the visualizations whose text carries claims.
I compared them against `research/*.md`, `experiments/simulation/RESULTS.md`, `experiments/elastic-prototype/RESULTS.md`,
`demo/RESULTS.md`, `REVIEW.md`, `runtime/README.md`, `runtime/src` (client, copy, leader, directory, policy, node,
sim) and `runtime/test`. `src/data/results.ts` matches its source files row by row.

**Blood.** I checked the Blood chapter against `blood/ticket_sale.blood`, `blood/build.sh` and
`blood-src-download/repo` (README; docs/guide effects, ownership, concurrency, testing and ffi; docs/targets). Every
claim was supported: pre-alpha, no backward compatibility, ownership-checker gaps, `needs`/`fails`/`provide`,
missing/ambiguous/cyclic provider errors, read borrows vs `mut`/`move`, `Portable`, `Tasks.Deterministic` and
`SimClock`, seeded tests, the wasm32 targets, and `PoolTasks` running inline on wasm. Real and proposed are separated
correctly. I changed one overstatement: "state can cross threads and machines" now reads "`Portable` values may
cross threads".

**Novelty.** The Prior art chapter's claim matches `research/landscape.md`. The broad claim fails. Akka is the
closest prior art. No documented actor API was found that combines regional reads, concurrent mergeable writes, a
movable exclusive writer and automatic addition and retirement of replicas on one identity.

**Build.** `npm run build` works with the changed `runtime/src`. `regions.ts` and `node.ts` still export
`DEFAULT_REGIONS`, `DEFAULT_RTT_MS` and `DEFAULT_CONFIG`. The build produces 13 pages, and Pagefind indexes 12 of
them. There are no warnings.

**QA.** I ran headless Playwright with system Chrome against `astro preview`:
- Every page got a full-page screenshot at 1440×900 and at 390×844, in both mobile-emulation and plain viewport
  modes.
- An overflow scan reported every element that extends past the viewport and is not inside a scroll container.
- Console errors and warnings were logged on every page.
- I took per-step screenshots of every new and changed stepper, at both widths.
- `scripts/interact.mjs` steps every stepper, drags every slider and presses every toggle. I also clicked every new
  control separately.
- I tabbed through 60 focusable elements on a chapter and checked that each one has a visible focus indicator.
- With `reducedMotion: "reduce"`, I compared four live models twice, 1.5 s apart, to confirm they draw a static frame.
- I searched with Pagefind for "escrow", "logFloor" and "linearizable", which returned 5, 2 and 4 results.

The final run had 0 console errors, 0 overflowing elements on any page at either width, no focusable element
without a visible indicator, and all four reduced-motion models were static.

## What I fixed

### Accuracy (review findings)
- **Method classes:** the class table now says exclusive is "linearizable among exclusive ops" (finding 10). I added
  a definition of *linearizable* and a pointer to where gossip, lattice and shares are explained.
- **Merging:** added the convergence bug and its `logFloor` fix (finding 2). The honest callout now mentions the
  lossy harness.
- **Leader:**
  - Qualified "linearizable" and explained why a decision such as "close once sold ≥ X" would be made on stale data.
  - Corrected "the old leader seals itself before the new one is announced". In the code the gate is closed first,
    the successor publishes during `activate`, and the old leader seals after `activate` answers.
  - Separated the linearizability test from the randomized harness, and gave the test count as 25.
  - Added the section "When a handoff message is lost", covering findings 3, 5 and 6 (fixed) and finding 9 (open).
- **Handoff stepper:** topology publish moved to step 3 (it happens inside `activate`); step 3 now mentions the
  full-state fallback and the activate retry with the gate closed; step 4 seals only after `activate` answers.
- **Fencing stepper:** the reset step now covers the handoff abort (finding 3) and the unretried `retire`
  (finding 9).
- **Escrow:**
  - Added the section "When a reply is lost", with the 24 duplicate tickets and the numbered, acknowledged returns
    (finding 1). It also covers the `release` mirror bug and the retried final gossip (finding 7).
  - Added the lossy harness.
  - Added the non-atomic `audit()` caveat (finding 11, with the 428 vs 422 example).
- **Demo:**
  - Added a callout on the `ok/s` caveat. Plain's 236 at 600 is an artefact, and the 600/s rows are host-bound with
    a median of about 2 s.
  - The chart caption no longer says "elastic served everything up to 600/s". Both charts shade the host-bound rows.
  - Added the review's reproduction table and its judgement that the benchmark is fair.
- **Limits:**
  - New section "What the code review found", with a findings table (fixed and open) and plain-language notes on
    the three open issues.
  - The failures section now says that lost messages are tested and crashes and partitions are not.
  - The client-retry bullet now says the router no longer re-runs ambiguous writes.
  - The evidence table gained a lossy-harness row and the linearizability qualifier.
- **API:**
  - The router's retry rule now covers reads-only re-run (finding 4).
  - Added the `audit()` caveat.
  - The test list now has 25 tests, including the 10 review tests and the simulator's `fault` option.
- **Landing, Why and the novelty matrix:**
  - "0 oversold at up to 3× capacity" is now "twice capacity with no errors", because the 3× row is host-bound.
  - "failures untested" is now "lost messages tested, crashes and partitions not".

### Accuracy (older errors)
- Scaling and Limits said the simulation shows key-splitting beating elastic "once exclusive ops reach about
  30%". No results file says this. The prototype has key-split ahead only at 80% exclusive (1.75× vs ≤ 1.15×), while
  elastic still won at 30% (2.7–3.0× vs 1.77×). The simulation's static shards lose to a single object from 5%
  exclusive. Both chapters are corrected.
- The region-shift chart's x-axis stopped at 30 s, but the data runs to 39.5 s, so the lines drew past the plot. The
  axis now runs to 40 s.

### New visualizations (5)
- `LostReply` (Escrow): a stepper showing the double-sale before the fix and the numbered-return fix after it.
- `PrimaryMoves` (Prior art): a live model. It runs "move the primary on each remote call" (Akka request-region mode
  as `research/landscape.md` describes it, simplified) against this runtime's `decide()` policy, using EWMA demand,
  a 25% gain and a 5 s cooldown. You can pick one of three traffic patterns, and it counts moves and mean latency.
- `PoolShapes` (Prior art): Shopify's pool, MRV, bounded counters and this runtime's escrow, compared by where the
  pieces live and who rebalances them.
- `RetryRule` (API): pick a method class and an outcome to see what `ElasticClient.dispatch` does.
- `SequenceShip` (API): build a step list and caller region to see whether `sequence()` ships the list, with
  latencies from the runtime's RTT table.

Prior art and API now have 4 figures each.

### Layout, interaction and accessibility
- On phones, wide figure SVGs were scaled to about 0.35×, which made their text about 4 px tall. Base.astro now
  wraps each figure SVG with a viewBox of 600 or more in a `.viz-scroll` box. Below 640 px this box keeps the SVG at
  least 640 px wide and scrolls it sideways, while captions and controls stay in place.
- Stepper bars overflowed the page on phones (From scratch, Escrow). The dots now shrink.
- Markdown tables widened the Demo page on phones. Below 760 px they now scroll inside `.prose`.
- Keyboard focus on the stepper root (`tabindex=0`) was set to `outline: none`. It now gets a `:focus-visible`
  outline.
- Handoff stepper: the request arrows covered the "old leader · us-east" label, and the forwarded-op arrows crossed
  the tail label. Both were moved.
- Demo chart: the "plain's modelled cap" label sat on top of the data lines. `LineChart` gained a right-aligned
  hline label for this.
- `--muted` went from #5f6880 (3.3:1 on the background) to #7a839a (about 4.8:1). It is used for small source lines
  and step counters.

## What's left
- **Mobile figure text.** It is legible now, but only by scrolling sideways. Phone-specific layouts for the
  densest models (EscrowSim's ticket grid, GossipCounter) would read better.
- **Contrast on panels.** On the lighter figure-panel background, `--muted` text is a little below 4.5:1. I have not
  audited every inline SVG `fill` colour for contrast.
- **Stepper tap targets.** The dots are 4 px tall. The Back and Next buttons are the usable controls on touch
  screens.
- **PrimaryMoves.** It models Akka's rule from the landscape review's prose and is not a measurement of Akka. The
  caption says so.
- **Open runtime findings.** Findings 9, 10 and 11 are now described on the site. Once they are fixed in
  `runtime/`, the Leader, Escrow, Limits and API pages need another update.
- **`demo/RESULTS.md` table.** The main table still shows the original `ok/s` numbers. The site quotes them with the
  caveat rather than recomputing them.
- **Preview server.** An `astro preview` server for this site was already running on port 4391 (pid 96826, started
  11:11, not by me). I used it and left it running. I started no servers.

# Second edition (2026-12-25)

The site was rewritten for runtime 0.3 and the documents that came after the first edition. It went from 12 to 20 chapters. The
sections above describe the first edition; several components they name are gone.

## What changed

- **New chapters:** fields, retries and keys, durability and deploys, where it stops working, what the reviews found,
  beyond Cloudflare, agents, the road ahead.
- **Rewritten:** method classes (three, not four), leader, quantities (was escrow), limits, demo, API, the landing
  page. **Updated:** why, merging, scaling, Blood, prior art.
- **Real code instead of copies.** Samples are read from the repository or type-checked against the runtime. Twelve
  figures run the real runtime in the page. `EscrowSim`, a model written by hand, is replaced by it.
- **Removed:** `EscrowSim`, `Eviction`, `SequenceShip`, `HeavyChart`.

## What was checked

On the production build, with headless Chrome, one browser at a time:

| check | result |
|---|---|
| `npm ci && npm run build` | 21 pages, 20 indexed, no warnings |
| `npm run check:snippets` | no type errors |
| `links.mjs` | 743 links, none broken |
| `screenshots.mjs` | every page at 1440 and 390 px: no console output, nothing wider than the page |
| `interact.mjs` | every control used, no console output |
| `scenarios.mjs` | 19 claims of the live figures hold, such as 400 sold and none twice, no ticket lost in six crashes, and a double count without the fix |
| `access.mjs` | 1,229 keyboard stops with a visible focus; 95 figures stand still under reduced motion; search finds the new chapters |

I looked at a picture of every new figure on the desktop, at each step of the new steppers, and at most new figures on
a phone. That led to these fixes: titles squeezed by a long label on phones, cut corners of wrapped button groups, labels that overlapped
in the crossover, stress, rerun and output-gate figures, a stray message in the retry diagram, a count of stranded units that left
out units on their way back, small text with too little contrast, and SVG motion that ignored reduced motion.

## What remains

- **Wide diagrams scroll sideways on phones**, as before. There are no separate phone layouts.
- **The limits study ran on an earlier runtime.** Its thirteen bugs are fixed, and it was not run again. The chapter says so.
- **Numbers in `reviews.ts`, `DurabilityCost`, `HostLeaks` and part of `LimitChart` are copied by hand.** Nothing notices when
  their source changes.
- **Contrast** was checked for the shared text colours, not for each label inside each figure.
- **Only Chrome was used.** The live figures need `structuredClone`, `MessageChannel` and `:has()`.
- `llms.txt` in the repository root still lists the old chapter files; it is outside `site/`.
- The demo page shows stills. The new film is not made yet.
