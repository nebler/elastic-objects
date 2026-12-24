# Demo: one ticket sale, a Durable Object vs an elastic object

One crowd buys from two backends at once: an ordinary Durable Object, and an elastic object that copies itself toward the crowd. A directed story explains what happens, and an audit counts every ticket at the end.

![The leader follows the crowd to Asia](showcase/3-leader.jpg)

## Run the showcase

```sh
cd demo && npm run showcase        # or: bun run showcase
```

Open http://localhost:8788 and click **Play the story** (about 90 s). Ctrl-C stops everything. The first run installs what is missing; it needs Node 22 or later. The presenter script, and what backs each claim on screen, are in [`SHOWCASE.md`](../SHOWCASE.md).

**Break it yourself** has the manual controls. While the sale runs you can force the leader to another region, move or double the crowd, or release more tickets, then audit.

| port | process |
|---|---|
| 8787 | the real Worker, on workerd (`worker/scripts/serve.mjs`) |
| 8788 | the load generator, which also serves the dashboard (`load/control-server.ts`) |

To record it again: `npm install`, then `npm run record` while the showcase runs. It needs Chrome and ffmpeg, and writes `showcase/story.mp4`, `story.webm` and six stills.

## Parts

- `worker/`: the backend, a Cloudflare Worker implementing [`CONTRACT.md`](CONTRACT.md):
  - `/api/plain/*`: one ordinary Durable Object in `us-east`;
  - `/api/elastic/*`: the `TicketSale` elastic object (`runtime/examples/ticket-sale.ts`) on `@elastic-objects/runtime`.
- `dashboard/`: the story and the manual controls.
- `load/`: the load generator.

Everything runs locally. Five regions (us-east, us-west, eu, asia, sa) are simulated by injecting latency between them.

## Run the parts by hand

```sh
cd demo/worker && npm install
npm run serve                                # workerd directly, on http://127.0.0.1:8787
npm run serve -- --var CPU_MS_PER_OP:20      # with a setting changed
npm run dev                                  # wrangler dev: hot reload, but far slower
```

Use `serve` for load. `wrangler dev` adds a proxy Worker, request logs and span export, and it stalled for up to 15 s at 250 requests/s. On workerd directly, the same Worker answers 800/s with no lag.

Try it:

```sh
B=http://localhost:8787/api
curl -XPOST $B/elastic/reset -d '{"tickets":1000}'
curl -XPOST $B/elastic/buy   -d '{"region":"asia","userId":"u1"}'   # {"ok":true,"ticketId":...}
curl -XPOST $B/elastic/join  -d '{"region":"eu","userId":"u1"}'
curl "$B/elastic/stock?region=sa"                                  # {"remaining":999,"stalenessMs":...}
curl $B/elastic/stats; curl $B/elastic/audit
curl -XPOST $B/elastic/move -d '{"region":"eu"}'                    # force a leader handoff
curl $B/blood                                                      # Blood wasm kernel self-test
```

Swap `elastic` for `plain` for the baseline. The endpoints, error codes and extensions are listed in `CONTRACT.md`.

## Settings (`worker/wrangler.jsonc` vars, or `--var KEY:VALUE`)

| var | default | meaning |
|---|---|---|
| `LATENCY_SCALE` | 1 | multiplies the injected RTTs (us-east↔eu 80 ms, ↔asia 150 ms, ↔sa 120 ms, same region 2 ms) |
| `CPU_MS_PER_OP` | 5 | virtual CPU per op, in both modes. 1 ms models the ~1k req/s DO limit; 5 scales it down 5×, so plain saturates near 200 ops/s before the local host does |
| `MAX_QUEUE_MS` | 250 | an object answers `overloaded` beyond this much queued work |
| `MAX_INFLIGHT` | 300 | per mode, the Worker sheds requests beyond this many in flight (host protection; it models nothing) |
| `DURABLE` | 0 | `1` makes the elastic side persist every acknowledged op. Off because the plain object keeps its sale in memory, so both sides do the same work |
| `GOSSIP_MS` | 50 | copy ↔ leader gossip interval while busy |
| `HOME_REGION` | us-east | plain DO, directory and first leader |

The showcase sets `CPU_MS_PER_OP=20`, so one object is modelled at 50 requests/s and the crowd offers 250. The ratio is what matters, and the low rate leaves the laptop room to spare.

## What it shows

- **Plain:** every request travels to us-east (asia pays 150 ms RTT). At about 200 ops/s the queue passes 250 ms, and requests get `overloaded`.
- **Elastic:**
  - with traffic, copies spawn in each region (≥ 10 ops/s per region), so reads and joins are served in-region at ~2 ms plus queueing;
  - `buy` spends the local copy's escrow share, so it is local too;
  - copies borrow from the leader when they run low (`borrow` events) and return excess when idle;
  - the leader moves toward the region that does the most exclusive work: borrows and `addtickets` (`leader_move` events, with the pause in ms);
  - `audit` always shows `oversold: 0`, `duplicateTickets: 0` and `conserved: true`.

## Benchmark

```sh
cd demo/worker && npm run serve &
node scripts/bench.mjs --url http://127.0.0.1:8787 --rates 100,200,400,800 --secs 10 --warmup 5
```

This is an open-loop load: 80% stock, 15% join, 5% buy. Client regions are weighted us-east .35, eu .30, us-west .15, asia .15, sa .05. Results are in [`RESULTS.md`](RESULTS.md).

### Caveats

- Locally the Worker and every object share **one workerd process**. The copies' capacity comes from the virtual-CPU model (`runtime/src/core/cpu.ts`), not from real parallelism.
- Wide-area latency is injected, not measured. Nothing has been deployed.
- Results depend on what else the machine is running. The dashboard says so on screen when this computer, not the objects, drops requests.
- An idle in-memory sale is evicted after a few seconds without requests. The dashboard then opens a new one.
