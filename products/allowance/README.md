# Allowance

A prepaid allowance that gateways in several regions can spend at once, and that cannot be overspent by calls that cost no more than they reserved. A prototype on the elastic runtime. Nothing here is deployed.

What it promises, what it does not, and how it compares: [`plan/allowance.md`](../../plan/allowance.md).

```ts
const allowance = new AllowanceHttpClient({ url, token, region: "eu" });

const r = await allowance.reserve({ allowance: ["org:acme", "key:k1"], call: "req-81:1", amount: 7_500 }); // the most it can cost, in micro-dollars
if (!r.granted) return refuse(r.reason);                    // exhausted, in_debt, not_found, unavailable, unknown
const answer = await callTheModel();
void allowance.settle({ hold: r.hold, used: answer.cost }); // the rest comes back. Nobody waits for this
```

`guarded(allowance, {...}, call)` does all of this, and settles in full if a call fails in a way that may have been billed.

## Run it

```sh
cd runtime && npm ci                      # first: this imports it
cd products/allowance && npm ci
npm run typecheck && npm run test:sim && npm run test:workers
npm run bench                             # simulated latency against a central reservation
npx wrangler dev --port 8830 --var ALLOWANCE_TOKEN:dev      # the HTTP API, on local workerd
```

`SEEDS=100 npm run test:sim -- test/chaos --testTimeout=60000000` runs the random test longer; `FROM=n` picks the first seed.

LiteLLM, end to end, with a fake model server (needs `pip install 'litellm[proxy]==1.115.1'` in a virtual environment, about 900 MB): `python gateways/litellm/e2e.py`.

## Files

| Path | What it is |
|---|---|
| `src/allowance.ts` | The elastic object. `reserve` is a merge, everything that closes a hold is exclusive |
| `src/service.ts` | Several allowances per call, safe repeats, refills and sweeps on demand |
| `src/worker.ts` | The HTTP API |
| `src/client.ts` | The TypeScript client and `guarded`. No dependencies |
| `src/reconcile.ts` | Do the receipts explain where every unit went? |
| `gateways/litellm/` | The LiteLLM hook, and its end-to-end run |
| `local/upstream.ts` | A fake model server that keeps the true bill |
| `test/schedules.sim.test.ts` | Exact schedules: ten callers for one unit, lost acknowledgements, clocks that disagree |
| `test/chaos.sim.test.ts` | Crashes, lost messages, leader moves and unreliable callers, all at once |

To use only the object: `import { Allowance, defineAllowance } from "products/allowance/src/index.js"`. `defineAllowance(name, { typicalHold })` makes one for another unit, such as tokens.
