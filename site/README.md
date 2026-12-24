# Elastic Objects: documentation site

An Astro static site that explains elastic objects from scratch: twelve chapters written in MDX, with a landing page and
about 45 visualizations (step-through diagrams, live models, interactive charts). It is built for GitHub Pages at
`https://nebler.github.io/elastic-objects/`.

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

- `../blood/ticket_sale.blood`: shown with annotations on the Blood page. The annotations find their lines by
  searching the source.
- `../blood/ticket_sale.wasm`: bundled as an asset. The Blood page and the escrow page call it in the browser.
- `../runtime/src/core/regions.ts` and `node.ts`: the RTT matrix and the default config are imported from here.
- `../experiments/simulation/results/*.json`: time series are extracted into `src/data/sim-series.json` by
  `python3 scripts/extract-sim.py`. Run it again after the simulation is re-run.

The other numbers are copied by hand into `src/data/results.ts`, and each block names the results file it comes
from. Every figure says where its numbers come from: *measured*, *simulated*, *live model* (the mechanism
re-implemented in the browser), *real code* or *illustration*.

## Check

With `npm run preview` running on port 4321:

```sh
node scripts/screenshots.mjs http://localhost:4321/elastic-objects   # full-page shots → screenshots/, exits 1 on console errors
node scripts/figshots.mjs http://localhost:4321/elastic-objects docs/escrow/   # one shot per figure → screenshots/figs/
node scripts/interact.mjs http://localhost:4321/elastic-objects      # clicks every stepper, slider and toggle; exits 1 on errors
```

These scripts use `playwright-core` with the system Chrome (`channel: "chrome"`).

## Deploy to GitHub Pages

`astro.config.mjs` sets `site: "https://nebler.github.io"` and `base: "/elastic-objects"`. All internal links go
through `import.meta.env.BASE_URL` or are relative. To deploy, add a workflow like the one below at
`.github/workflows/site.yml`. It is not committed yet. Then set Pages → Source to "GitHub Actions" in the repository
settings.

```yaml
name: site
on:
  push: { branches: [main], paths: ["site/**", "blood/**", "runtime/src/**", "experiments/simulation/results/**"] }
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
  components/ui/             Figure, Stepper (step-through), Callout, Eq, Img
  components/chart/          build-time SVG LineChart and BarChart
  components/viz/            one component per visualization
  lib/viz.ts                 rAF loop gated on visibility, reduced-motion check, seeded RNG, tween
  lib/blood.ts               loads ticket_sale.wasm in the browser
  lib/blood.tmLanguage.json  a small TextMate grammar so Blood code is highlighted as Blood
  lib/world.ts               continent outlines (copied from demo/dashboard)
  data/                      numbers from the results files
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
