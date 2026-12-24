/** Demo settings from wrangler vars, shared by both modes so the comparison is fair. */
import { DEFAULT_REGIONS } from "@elastic-objects/runtime";
import type { RuntimeOptions } from "@elastic-objects/runtime/cloudflare";
import { Latency } from "@elastic-objects/runtime/core";

export interface Env {
  PLAIN: DurableObjectNamespace;
  ELASTIC: DurableObjectNamespace;
  ASSETS?: Fetcher;
  LATENCY_SCALE?: string;
  CPU_MS_PER_OP?: string;
  MAX_QUEUE_MS?: string;
  GOSSIP_MS?: string;
  HOME_REGION?: string;
  MAX_INFLIGHT?: string;
  DURABLE?: string;
}

export const REGIONS = DEFAULT_REGIONS;

export function settings(env: Env) {
  const cpu = Number(env.CPU_MS_PER_OP ?? 5);
  return {
    home: env.HOME_REGION ?? "us-east",
    latencyScale: Number(env.LATENCY_SCALE ?? 1),
    cpuMs: cpu,
    maxQueueMs: Number(env.MAX_QUEUE_MS ?? 250),
    gossipMs: Number(env.GOSSIP_MS ?? 50),
    /** Elastic side only: write every acknowledged op to storage. The plain DO keeps its sale in memory. */
    durable: env.DURABLE === "1",
    maxInflight: Number(env.MAX_INFLIGHT ?? 300),
  };
}

export function latency(env: Env) {
  return new Latency({ scale: settings(env).latencyScale });
}

export function runtimeOptions(env: Env): RuntimeOptions {
  const s = settings(env);
  return {
    latency: { scale: s.latencyScale },
    config: {
      home: s.home,
      durable: s.durable,
      gossipMs: s.gossipMs,
      maxQueueMs: s.maxQueueMs,
      cpuMs: { read: s.cpuMs, merge: s.cpuMs, exclusive: s.cpuMs, gossip: s.cpuMs / 20 },
    },
  };
}
