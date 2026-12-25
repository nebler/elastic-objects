# 0001: settings that deployed objects need

`git apply deploy/patches/0001-config-for-deployed-objects.patch`. Not applied: `runtime/` belongs to others. Stage 1 runs without it.

| Setting | Why |
|---|---|
| `config.virtualCpu: false` | Today `cpuMs` both delays calls and is the only load signal. The lab sets it to 0, so that nothing is modelled. Then every copy reports a utilization of 0, and a busy region never gets a second copy (`copy.ts`, `takeUtilization`; review finding P8). With the patch, `cpuMs` is an estimate that is only added up. Set it from the measured ceiling: `1000 / (calls per second)` |
| `config.hostRegions` | [Durable Objects do not run in South America](https://developers.cloudflare.com/durable-objects/reference/data-location/). The hint `sam` puts them in eastern North America. A `sa` copy therefore costs a copy and saves nothing. The patch allows callers in a region that holds no copies |
| `hints` | Overrides `LOCATION_HINTS`, e.g. `{ asia: "apac-ne" }`, without a change to the runtime |

Defaults are unchanged. If it is applied, `runtime/README.md` needs a sentence under "Known gaps".
