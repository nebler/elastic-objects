/**
 * What a definition needs. It imports nothing of Cloudflare's, so the file that
 * defines an object can also be loaded by a unit test in Node.
 *
 *   ./cloudflare  host the object on Durable Objects, and call it from a Worker
 *   ./test        the simulator-backed test kit
 *   ./core        for adapters that host the runtime somewhere else
 */
export { type Client, type Admin, type ObjectAudit, type Stub } from "./core/typed.js";
export type { CallOptions } from "./core/client.js";
export {
  type Classes,
  type Ctx,
  type Elastic,
  type ElasticSpec,
  type Method,
  type Methods,
  type ReadCtx,
  type Settled,
  defineElastic,
} from "./core/elastic.js";
export { ElasticError, type FailureCode } from "./core/errors.js";
export { type Field, type Shape, type Taken, type View, type Where, counter, each, log, max, quantity, register, set, table } from "./core/fields.js";
export { type Config, DEFAULT_CONFIG } from "./core/node.js";
export { DEFAULT_REGIONS, type LatencyOptions, type Region } from "./core/regions.js";
