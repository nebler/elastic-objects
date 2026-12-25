# Elastic Objects: documentation site

An Astro static site that explains elastic objects from scratch: twenty chapters in MDX, a landing page and 79
visualizations. It is built for GitHub Pages at `https://nebler.github.io/elastic-objects/`.

**Many figures run the real runtime.** `runtime/src/core` and its simulator import nothing of Cloudflare's or Node's, so
`src/lib/rt.ts` loads them in the browser: real copies, gossip, borrowing, journals and leader moves on a virtual clock.
These figures are labelled *real runtime · simulated time*. If the runtime changes, they change with the next build.

## Develop

```sh
cd site
npm install
npm run dev          # http://localhost:4321/elastic-objects/
```

Search (Pagefind) only works on a production build, not under `astro dev`.

## Build and preview

```sh
npm run build        # astro build, then pagefind --site dist
npm run preview      # serves dist/ at http://localhost:4321/elastic-objects/
```

The build reads files from outside `site/`, so run it from a full checkout of the repository:

| what | where it is used |
|---|---|
| `runtime/src/` | the live figures, the RTT matrix, the table of defaults. `explore` runs during the build for chapter 3 |
| `runtime/examples/`, `examples/agent-swarm/swarm-board.ts` | code samples, through `components/ui/Source.astro` |
| `runtime/CONTRACT.md` | the contract figure. The build fails if the file changes its shape |
| `experiments/limits/results/*.json`, `examples/agent-swarm/results/*.jsonl` | charts |
| `demo/showcase/*.jpg` | the stills of the demo |
| `blood/ticket_sale.blood`, `blood/ticket_sale.wasm` | the Blood page; the module is also called in the browser |
| `experiments/simulation/results/*.json` | extracted into `src/data/sim-series.json` by `python3 scripts/extract-sim.py`. Run it again after the simulation is run again |

Other numbers are copied by hand into `src/data/results.ts` and `src/data/reviews.ts`, and into a few components. Each
block names its source.

**Code samples** are never typed into a chapter. They come from the repository, or from `src/snippets/`, whose files are also what
the figures run. Check them against the runtime (it needs `npm ci` in `runtime/` first):

```sh
npm run check:snippets
```

Every figure says where it comes from: *measured*, *simulated*, *arithmetic*, *real runtime*, *live model* (the mechanism
written again for the browser), *real code*, *from the repository* or *illustration*.

## Check

With `npm run preview` running on port 4321, one at a time (each starts one headless Chrome):

```sh
node scripts/links.mjs        # after a build: internal links, anchors, and paths in the repository. No browser
node scripts/screenshots.mjs  # every page at desktop and phone width → screenshots/. Fails on console output and overflow
node scripts/interact.mjs     # uses every stepper, slider, button and switch
node scripts/scenarios.mjs    # plays the live figures to the end and checks what they claim → screenshots/scenarios/
node scripts/access.mjs       # visible keyboard focus, search, and nothing that moves under reduced motion
node scripts/figshots.mjs http://localhost:4321/elastic-objects docs/fields/   # one picture per figure; PHONE=1, STEP=2, REDUCED=1
```

The pages come from `src/content/docs`, so a new chapter is checked without a change to the scripts. They use `playwright-core` with the system Chrome
(`channel: "chrome"`). `astro preview` may go on running in the background: stop it with `npx astro preview stop`.

## Deploy to GitHub Pages

`astro.config.mjs` sets `site: "https://nebler.github.io"` and `base: "/elastic-objects"`. All internal links go
through `import.meta.env.BASE_URL` or are relative. To deploy, add a workflow like the one below at
`.github/workflows/site.yml`. It is not committed yet. Then set Pages → Source to "GitHub Actions" in the repository
settings.

```yaml
name: site
on:
  push: { branches: [main], paths: ["site/**", "blood/**", "runtime/**", "examples/**", "demo/showcase/**", "experiments/**"] }
  workflow_dispatch:
permissions: { contents: read, pages: write, id-token: write }
concurrency: { group: pages, cancel-in-progress: true }
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
        working-directory: site
      - run: npm run build
        working-directory: site
      - uses: actions/upload-pages-artifact@v3
        with: { path: site/dist }
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: { name: github-pages, url: "${{ steps.d.outputs.page_url }}" }
    steps:
      - id: d
        uses: actions/deploy-pages@v4
```

Astro 7 needs Node ≥ 22.23.

## Layout

```
src/
  content/docs/NN-slug.mdx   the chapters (frontmatter: title, short, description, order, part)
  pages/index.astro          landing page
  pages/docs/[slug].astro    chapter layout: sidebar, table of contents, prev/next
  layouts/Base.astro         shell, top bar, search dialog, chart draw-in
  components/ui/             Figure, Stepper (step-through), Source (code from the repository), Callout, Eq, Img
  components/chart/          build-time SVG LineChart and BarChart
  components/viz/            one component per visualization
  lib/viz.ts                 rAF loop gated on visibility, reduced-motion check, seeded RNG, tween
  lib/rt.ts                  runs the runtime on its simulator in the browser: start a world, advance it while visible
  snippets/                  the objects that figures run and chapters show, type-checked against the runtime
  lib/blood.ts               loads ticket_sale.wasm in the browser
  lib/blood.tmLanguage.json  a small TextMate grammar so Blood code is highlighted as Blood
  lib/world.ts               continent outlines (copied from demo/dashboard)
  data/                      numbers from the results files and findings from the reviews
```

## Design notes

- The colour palette is a near-black navy (`#0f1420`) with the 3Blue1Brown blue (`#58c4dd`) and warm browns (`#a0785a`, `#c69c6d`).
  Yellow, green and red are used only for state.
- Fonts are system fonts with no external requests: Iowan Old Style or Palatino for body text, `ui-monospace` for code.
- Motion uses slow ease-in-out curves. Animation loops run only while a figure is on screen. With
  `prefers-reduced-motion`, every model draws a static frame, CSS transitions are cut to 1 ms, and loops start only
  when you press Play.
- Dependencies are pinned: `astro`, `@astrojs/mdx`, `pagefind` and `playwright-core`. There is no client-side
  framework; the visualizations are SVG or canvas with small TypeScript modules.
