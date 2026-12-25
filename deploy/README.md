# deploy: the runtime on real Durable Objects

Everything needed to measure the runtime on deployed Cloudflare, once, and to remove it again. **Nothing has been deployed.** The runbook, the costs and the risks are in [`../plan/deployment.md`](../plan/deployment.md).

```sh
cd deploy/worker && npm ci && cd ../..
node deploy/run.mjs plan        # stages, caps and costs
node deploy/run.mjs dry-run     # typecheck and bundle all six Workers
node deploy/run.mjs local       # rehearse every step on local workerd, about 4 minutes
node deploy/run.mjs smoke       # stage 1: asks for approval, deploys, measures, removes everything
node deploy/run.mjs teardown    # if a run left something behind
```

`smoke`, `standard` and `stress` ask a person to type the name of the stage. There is no flag for it, so a script or an agent cannot approve a deployment. They also refuse if the runtime or this directory has uncommitted changes.

| Path | What it is |
|---|---|
| `worker/wrangler.jsonc` | The lab Worker `eo-lab`. It owns all Durable Objects |
| `worker/gen.jsonc` | The same code as five load generators, `eo-lab-gen-<region>`, each pinned by a placement hint. They bind to the lab's objects |
| `worker/src/objects.ts` | The ticket sale and the spend budget. Build v2 adds a field and a method |
| `worker/src/guard.ts` | The kill switch, the budget of calls and the time limit |
| `worker/src/gen.ts` | The load generator |
| `worker/src/probes.ts` | Platform measurements without the elastic runtime |
| `scripts/lab.mjs` | The run: steps, checks, stop conditions |
| `scripts/cloud.mjs` | Deploy and teardown, tested against a fake wrangler |
| `scripts/stages.mjs`, `cost.mjs` | Size and cost of each stage |
| `scripts/report.mjs` | JSON results to Markdown tables |
| `results/` | Results. `local-rehearsal*` are not measurements of Cloudflare |
| `patches/` | A proposed change to the runtime. Not applied |

Tests of the scripts: `cd deploy/worker && npm run typecheck && npm test`.

Secrets are made for each deployment, and kept in `deploy/.state/`, which git ignores. Teardown deletes them.
