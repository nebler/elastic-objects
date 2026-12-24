/** For adapters: what it takes to host elastic objects on something other than Durable Objects. Applications use the package's main entry. */
export { type Clock, type Rand, coalescingClock, realClock, seeded } from "./clock.js";
export { type CallOptions, type ClientDeps, ElasticClient } from "./client.js";
export { VirtualCpu } from "./cpu.js";
export type { ElasticDef, OpClass } from "./define.js";
export type { Elastic, Methods } from "./elastic.js";
export type { Shape } from "./fields.js";
export type { Secret } from "./envelope.js";
export { ElasticError, type Failure, type FailureCode, failure, failureOf } from "./errors.js";
export { type ElasticEvent, Window } from "./events.js";
export { type ElasticNode, createNode } from "./host.js";
export { CHECKPOINT } from "./journal.js";
export { type Config, DEFAULT_CONFIG, type DeepPartial, type Deps, type Net, type NodeStorage, type Outcome, type Topology, names, withConfig } from "./node.js";
export * from "./regions.js";
export { STALE_UNKNOWN } from "./replica.js";
export { type Client, typedClient } from "./typed.js";
