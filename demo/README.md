# Demo: one ticket sale, plain DO vs elastic object

- `worker/`: the backend, a Cloudflare Worker implementing [`CONTRACT.md`](CONTRACT.md):
  - `/api/plain/*`: one ordinary Durable Object in `us-east`;
  - `/api/elastic/*`: the `TicketSale` elastic object (`runtime/examples/ticket-sale.ts`) on `@elastic-objects/runtime`.
- `dashboard/`: the live dashboard (built to `dashboard/dist`, served by the Worker).
- `load/`: the load generator.

Everything runs locally. Five regions (us-east, us-west, eu, asia, sa) are simulated by injecting latency between them.

## Run

```sh
cd runtime && npm install && cd ..           # the runtime (tests: npm test)
cd demo/worker && npm install
npm run dev                                  # wrangler dev on http://localhost:8787
# PORT=8790 npm run dev                      # another port
```

`npm run dev` adds `--assets ../dashboard/dist` when the dashboard has been built, so `http://localhost:8787/` shows it. Wrangler's logs go to `demo/worker/.wrangler/logs`, and telemetry is off.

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
| `GOSSIP_MS` | 50 | copy ↔ leader gossip interval while busy |
| `HOME_REGION` | us-east | plain DO, directory and first leader |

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
cd demo/worker && npm run dev &      # in another terminal
node scripts/bench.mjs --url http://127.0.0.1:8787 --rates 100,200,400 --secs 10 --warmup 5
```

This is an open-loop load: 80% stock, 15% join, 5% buy. Client regions are weighted us-east .35, eu .30, us-west .15, asia .15, sa .05. Results are in `RESULTS.md`.

### Caveats

- Locally the Worker and every DO share **one workerd thread**. The elastic copies' capacity comes from the virtual-CPU model (`runtime/src/core/cpu.ts`), not from real parallelism, and the real HTTP stack tops out at a few hundred to ~1k req/s on a laptop.
- Absolute numbers depend heavily on what else the machine is running.
- The bench uses a bounded keep-alive socket pool. Node's global `fetch` opens a socket per in-flight request, and on macOS that ends in port exhaustion and multi-second connect stalls that look like server latency.
