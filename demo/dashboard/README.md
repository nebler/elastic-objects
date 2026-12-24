# Flash-sale dashboard

A single-page dashboard: Vite + vanilla TypeScript, with no runtime dependencies. It shows a plain Durable Object and an elastic object side by side under identical load (see `../CONTRACT.md`).

![screenshot](./screenshot.png)

Each pane shows:
- **Tickets remaining.** A large counter, a sold bar, the queue (join) count, and an **oversold** counter. The oversold counter is live (`sold − 10,000`); after an audit it shows the audited figure.
- **KPIs.** Served ops/s, error %, p99, copy count, and leader (home) region.
- **World map.** A hand-drawn SVG dot grid with no tile server.
  - Region dots, with soft "crowd" halos sized by the load generator's current region weights.
  - Elastic copies are concentric rings that animate in and out. Spawn and retire events also pulse.
  - The **leader** is a gold marker that glides between regions on `leader_move` and leaves a fading trail.
  - **Escrow shares** are brown bars beside each region, on a relative scale with the counts shown. If the backend reports `pool`, the leader label shows it.
  - **Borrow** events are arcs that draw from donor to borrower, with the amount. If the event names no donor, the arc starts at the leader.
  - In plain mode, the home object pulses rust-red as it overloads.
- **Charts.** Throughput (served vs failed) and p99 over the last 60 s. Both panes **share a y-scale**. The plain pane marks one object's ~1k ops/s ceiling.
- **Event log.** Bursts of the same kind are collapsed (for example `borrow ×12`).

The header has scenario buttons (Ramp, Spike 10×, Follow the sun, Sell out, Stop, Reset), progress, and the crowd's region mix. **Audit** lights up once a side sells out. It calls `/api/:mode/audit` for both modes and shows the result as a reveal: count-up rows, a drawn check or cross, and how long each side took to sell out.

## Run

```sh
cd demo/dashboard && bun install          # or npm install

# backend on :8787 (W1's `wrangler dev`, or the mock), plus the control server
bun run ../load/mock-server.ts &
BACKEND=http://localhost:8787 bun run ../load/control-server.ts &

bun run dev                               # http://localhost:5173
# point at other ports:
API_TARGET=http://localhost:8796 CONTROL_TARGET=http://localhost:8788 bun run dev

bun run build                             # -> dist/ (type-checks first)
```

In dev, Vite proxies `/api` to `API_TARGET` (default :8787) and `/control` to `CONTROL_TARGET` (default :8788).

The built `dist/` uses relative asset paths, and the Worker serves it as static assets. In that setup the dashboard calls `/api` on its own origin. For the control server it tries `/control` first, then `http://localhost:8788/control`; the control server sends CORS headers. If the control server isn't running, the scenario buttons are disabled and a hint is shown.

Query parameters:
- `?api=http://host:port` uses another backend origin.
- `?control=http://host:port/control` uses another control server.
- `?tickets=N` sets the ticket total (default 10000).

## Files

| File | Contents |
|---|---|
| `src/main.ts` | Polling at 2 Hz, the panes, controls, and the audit reveal. |
| `src/map.ts` | The SVG map layer: rings, leader, shares, arcs. |
| `src/world.ts` | Coarse continent polygons, the projection, and the dot-grid generator. |
| `src/chart.ts` | A small canvas line/area chart. |
| `src/style.css` | Dark navy and charcoal with muted blue and warm brown, in the spirit of 3Blue1Brown. |
