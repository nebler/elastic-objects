/** Settings shared by the lab Worker and the load generators. Nothing here is modelled: no fake latency, no virtual CPU. */
import type { RuntimeOptions } from "@elastic-objects/runtime/cloudflare";
import type { GuardDO } from "./guard.js";
import type { PlainDO, ProbeDO } from "./probes.js";

export interface Env {
  SALES: DurableObjectNamespace<any>;
  BUDGETS: DurableObjectNamespace<any>;
  PLAIN: DurableObjectNamespace<PlainDO>;
  PROBE: DurableObjectNamespace<ProbeDO>;
  GUARD: DurableObjectNamespace<GuardDO>;
  /** "v2" adds a field and a method to the ticket sale, for the version-skew test. */
  BUILD: string;
  /** Where this Worker's callers are: a region for a generator, "ingress" for the lab Worker. */
  REGION: string;
  /** "1" in local workerd: no location lookups. */
  LOCAL: string;
  ADMIN_TOKEN: string;
  INTERNAL_SECRET: string;
}

export const HOME = "us-east";

/** Hard limits. They hold whatever the driver asks for. */
export const LIMITS = {
  /** An arming lasts at most this long; then every object is destroyed. */
  armMinutes: 90,
  /** Object calls that one arming may buy. */
  armOps: 3_000_000,
  /** One generator request. Below the 10,000 subrequests of a paid Worker. */
  genOps: 9_000,
  genSeconds: 30,
  lanes: 50,
  /** Objects that one arming may create. */
  objects: 60,
  /** Units in one sale: `audit()` ships the whole state in one message. */
  tickets: 200_000,
};

export function runtimeOptions(env: Env): RuntimeOptions {
  if (!env.INTERNAL_SECRET) throw new Error("INTERNAL_SECRET is not set");
  return {
    latency: { scale: 0 },
    secret: env.INTERNAL_SECRET,
    config: {
      home: HOME,
      durable: true,
      locationHints: true,
      cpuMs: { read: 0, merge: 0, exclusive: 0, gossip: 0 },
      maxCopiesPerRegion: 2,
    },
  };
}
