import type { RivetOptions } from "../src/rivet.js";
export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
/** Same settings as runtime/test/workers.test.ts: injected latency at 10%. */
export const OPTS: RivetOptions = { secret: "test-secret", latency: { scale: 0.1 }, config: { topologyTtlMs: 100 } };
