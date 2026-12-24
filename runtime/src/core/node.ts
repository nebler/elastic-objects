/** Plumbing shared by every node: names, the network, config, results. */
import type { Clock, Rand } from "./clock.js";
import type { ElasticDef } from "./define.js";
import type { Latency, Region } from "./regions.js";

/** Messages between nodes. In a DO this is an RPC call plus injected latency. */
export interface Net {
  call<T = any>(from: Region, to: string, method: string, args?: unknown): Promise<T>;
}

export interface Config {
  /** Region of the directory and of the first leader. */
  home: Region;
  /** How often copies gossip deltas with the leader. */
  gossipMs: number;
  /** With nothing to send, copies only heartbeat this often. */
  idleGossipMs: number;
  /** How often the leader runs the spawn / retire / migrate policy. */
  controlMs: number;
  /** Reads older than this force a sync with the leader first. */
  maxStalenessMs: number;
  /** Virtual CPU cost per op, by class, in ms (1 ms ≈ the ~1k req/s DO limit). */
  cpuMs: { read: number; merge: number; exclusive: number; escrow: number; gossip: number };
  /** An object rejects ops with "overloaded" once it has this much queued work. */
  maxQueueMs: number;
  /** A copy refuses merges once this many deltas are waiting to be gossiped. */
  maxPendingDeltas: number;
  /** A region gets a copy once its demand reaches this many ops/s ... */
  spawnOpsPerSec: number;
  /** ... and loses its last copy after demand stays below half that for this long. */
  retireAfterMs: number;
  /** Add a copy in a region when its copies are busier than this (0..1). */
  scaleUpUtil: number;
  /** Remove a copy when they are less busy than this. */
  scaleDownUtil: number;
  maxCopiesPerRegion: number;
  /** Move the leader only if the new spot cuts weighted RTT by this fraction ... */
  leaderMoveGain: number;
  /** ... and no sooner than this after the last move. */
  leaderCooldownMs: number;
  /** ... and only if at least this many exclusive ops/s are arriving. */
  leaderMinOpsPerSec: number;
  /** How long routers cache the topology. */
  topologyTtlMs: number;
  escrow: {
    /** Smallest share a copy borrows. */
    minChunk: number;
    /** A copy borrows enough for this much of its recent demand. */
    horizonMs: number;
    /** Copies borrow ahead of time when their share drops below this much demand. */
    lowWaterMs: number;
    /** After hearing "exhausted", a copy says sold out for this long without asking again. */
    exhaustedBackoffMs: number;
  };
  /**
   * Persist every node, so an acknowledged op survives a restart (needs a
   * host with `storage.write`). `false` keeps all state in memory.
   */
  durable: boolean;
  /**
   * Extra group-commit window. 0 commits at once and batches only what
   * arrives while a commit is in flight. A few ms makes fewer, larger writes
   * and adds that much latency to every op that waits for one.
   */
  commitMs: number;
  /** Use DO location hints (production only). */
  locationHints: boolean;
}

export const DEFAULT_CONFIG: Config = {
  home: "us-east",
  gossipMs: 50,
  idleGossipMs: 1000,
  controlMs: 250,
  maxStalenessMs: 1000,
  cpuMs: { read: 1, merge: 1, exclusive: 1, escrow: 1, gossip: 0.05 },
  maxQueueMs: 1000,
  maxPendingDeltas: 20_000,
  spawnOpsPerSec: 10,
  retireAfterMs: 5000,
  scaleUpUtil: 0.6,
  scaleDownUtil: 0.15,
  maxCopiesPerRegion: 8,
  leaderMoveGain: 0.25,
  leaderCooldownMs: 5000,
  leaderMinOpsPerSec: 2,
  topologyTtlMs: 200,
  escrow: { minChunk: 4, horizonMs: 1000, lowWaterMs: 300, exhaustedBackoffMs: 100 },
  durable: true,
  commitMs: 0,
  locationHints: false,
};

export function withConfig(over: DeepPartial<Config> = {}): Config {
  return {
    ...DEFAULT_CONFIG,
    ...over,
    cpuMs: { ...DEFAULT_CONFIG.cpuMs, ...over.cpuMs },
    escrow: { ...DEFAULT_CONFIG.escrow, ...over.escrow },
  } as Config;
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/** A node's private durable store (DO storage, or the simulator's). */
export interface NodeStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  /**
   * Write all `rows` atomically (all or none after a crash; `undefined`
   * deletes the key) and resolve once they are durable. A host that omits
   * this runs its nodes in memory: a restarted node has lost its state.
   */
  write?(rows: Record<string, unknown>): Promise<void>;
}

/** What a node needs from its host (a Durable Object, or the simulator). */
export interface Deps {
  def: ElasticDef;
  net: Net;
  clock: Clock;
  rand: Rand;
  latency: Latency;
  config: Config;
  /** Ask the host to call `tick()` every `ms` (null stops it). */
  setTick(ms: number | null): void;
  storage: NodeStorage;
  /**
   * A storage write failed, so memory is ahead of the disk. The host should
   * drop this node and build it again. Until it does, every call throws.
   */
  fatal?(e: Error): void;
}

/** Result of any client-visible op. */
export type Outcome =
  | { ok: true; value: unknown; stalenessMs?: number; served: string }
  | { ok: false; reason: "overloaded" | "retired" | "error"; detail?: string };

export interface OpRequest {
  op: string;
  args: unknown;
  /** Region the client is in: demand is credited here, wherever the op runs. */
  origin: Region;
}

export interface Topology {
  epoch: number;
  version: number;
  leader: { name: string; region: Region };
  copies: { name: string; region: Region }[];
}

// Node names encode role and region, e.g. "TicketSale/3/copy/eu/2".
export const names = {
  directory: (obj: string, home: Region) => `${obj}/dir/${home}`,
  leader: (obj: string, epoch: number, region: Region, gen: number) => `${obj}/${epoch}/leader/${region}/${gen}`,
  copy: (obj: string, epoch: number, region: Region, n: number) => `${obj}/${epoch}/copy/${region}/${n}`,
  parse(name: string): { obj: string; role: "directory" | "leader" | "copy"; region: Region; epoch: number } {
    const p = name.split("/");
    if (p[1] === "dir") return { obj: p[0]!, role: "directory", region: p[2]!, epoch: 0 };
    return { obj: p[0]!, role: p[2] as "leader" | "copy", region: p[3]!, epoch: Number(p[1]) };
  },
  regionOf: (name: string) => names.parse(name).region,
};

export const clone: <T>(v: T) => T = (v) => structuredClone(v);
