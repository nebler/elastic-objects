/** Plumbing shared by every node: names, the network, config, results. */
import type { Clock, Rand } from "./clock.js";
import type { ElasticDef } from "./define.js";
import type { Secret } from "./envelope.js";
import { ElasticError, type Failure } from "./errors.js";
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
  /** A copy that has not heard from the leader for this long syncs before it serves a read. */
  maxStalenessMs: number;
  /** Virtual CPU cost per op, by class, in ms (1 ms ≈ the ~1k req/s DO limit). */
  cpuMs: { read: number; merge: number; exclusive: number; gossip: number };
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
  /**
   * Routers learn of topology changes from op replies. A topology older than
   * this is refreshed from the directory too, in the background.
   */
  topologyTtlMs: number;
  /** Deadline of every message between nodes. */
  rpcTimeoutMs: number;
  /** Deadline of a client call, retries included. A caller may give one call more time, but the router repeats it only this long. The same on every node and router. */
  opTimeoutMs: number;
  /** How long a purchase waits for other copies to hand tokens back. */
  releaseTimeoutMs: number;
  /** The leader unlists a copy it has not heard from for this long. */
  copyDeadMs: number;
  /** Routers avoid a node that failed to answer for this long. */
  suspectMs: number;
  /** A leader with no copies and nothing owed stops its timers after this long without an op. */
  sleepAfterMs: number;
  /**
   * Idempotency keys are remembered for `ttlMs`, or until an object has more
   * than `max` of them, but never for less than twice `opTimeoutMs`. If all of
   * `max` are younger than that, new calls with a key are refused as
   * "overloaded". So one object takes at most
   * `max / (2 * opTimeoutMs)` new keys a second: 1,000 with the defaults.
   */
  keys: { ttlMs: number; max: number };
  escrow: {
    /** Smallest share of a quantity that a copy borrows, in units of its `typicalTake`. */
    minChunk: number;
    /** A copy borrows enough for this much of its recent demand. */
    horizonMs: number;
    /** Copies borrow ahead of time when their share drops below this much demand. */
    lowWaterMs: number;
    /** After hearing "exhausted", a copy says sold out for this long without asking again. */
    exhaustedBackoffMs: number;
    /**
     * 0 (the default): off. While a copy that may hold tokens is silent, buyers
     * elsewhere are refused, for ever if it never comes back.
     *
     * Above 0: a copy sells only within this time of its last contact with the
     * leader, and once the time is surely over the leader calls its tokens
     * unsellable, so "sold out" can be said again. They are never issued again,
     * because the copy may have sold some of them. A copy that returns gives
     * the unsold ones back. A wrong clock can make "sold out" early, but cannot
     * oversell. At least twice `idleGossipMs`.
     */
    leaseMs: number;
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
  cpuMs: { read: 1, merge: 1, exclusive: 1, gossip: 0.05 },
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
  topologyTtlMs: 30_000,
  rpcTimeoutMs: 3000,
  opTimeoutMs: 10_000,
  releaseTimeoutMs: 1000,
  copyDeadMs: 5000,
  suspectMs: 2000,
  sleepAfterMs: 1000,
  keys: { ttlMs: 600_000, max: 20_000 },
  escrow: { minChunk: 4, horizonMs: 1000, lowWaterMs: 300, exhaustedBackoffMs: 100, leaseMs: 0 },
  durable: true,
  commitMs: 0,
  locationHints: false,
};

export function withConfig(over: DeepPartial<Config> = {}): Config {
  const config = {
    ...DEFAULT_CONFIG,
    ...over,
    cpuMs: { ...DEFAULT_CONFIG.cpuMs, ...over.cpuMs },
    escrow: { ...DEFAULT_CONFIG.escrow, ...over.escrow },
    keys: { ...DEFAULT_CONFIG.keys, ...over.keys },
  } as Config;
  const lease = config.escrow.leaseMs;
  if (lease !== 0 && !(lease >= 2 * config.idleGossipMs)) throw new Error("escrow.leaseMs must be 0 or at least twice idleGossipMs");
  if (config.keys.ttlMs < keepKeysMs(config)) throw new Error("keys.ttlMs must be at least twice opTimeoutMs: the router may repeat a call for that long");
  return config;
}

/**
 * No key is forgotten sooner. The router sends its last repeat within
 * `opTimeoutMs`; the rest is for that message to arrive, wait and be looked up.
 * A leader that is moving holds it for up to `rpcTimeoutMs`, so `opTimeoutMs`
 * should be well above that, as it is by default.
 */
export const keepKeysMs = (c: Config) => 2 * c.opTimeoutMs;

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
  /**
   * Ask the host to call `tick()` every `ms`. `null` stops it: the node then
   * holds no timer and no alarm, and may be evicted until the next message.
   * With `keepAlive` (the default) the host must also bring the node back if
   * it is lost while ticking, because it still owes something to somebody.
   */
  setTick(ms: number | null, keepAlive?: boolean): void;
  storage: NodeStorage;
  /**
   * Shared by the nodes and routers of an object. If set, every message must
   * carry it. A host whose nodes can be reached from outside must set it.
   */
  secret?: Secret;
  /**
   * A storage write failed, so memory is ahead of the disk. The host should
   * drop this node and build it again. Until it does, every call throws.
   */
  fatal?(e: Error): void;
}

/** Result of any client-visible op. */
export type Outcome =
  | {
      ok: true;
      value: unknown;
      /** Reads: upper bound on the age of what the read may have missed. */
      stalenessMs?: number;
      /** Reads: time since the serving copy last heard from the leader. */
      sinceSyncMs?: number;
      served: string;
      /** The answer of an earlier call with the same key; nothing ran now. */
      replayed?: true;
    }
  | Failure;

/**
 * An op's answer on the wire: it may tell the router about a newer topology.
 * `sure`: the leader has looked the key up, so "did not run" is also about
 * earlier calls with it. Without it, it is about this message only.
 */
export type Reply = Outcome & { topo?: Topology; sure?: true };

export interface OpRequest {
  op: string;
  args: unknown;
  /** Region the client is in: demand is credited here, wherever the op runs. */
  origin: Region;
  /** Idempotency key. Without `first`, only the leader runs the op, after asking every copy about the key. */
  key?: string;
  /** The caller has never sent this key before, so a copy may run it at once. */
  first?: boolean;
  /** The router takes this op for a read, and may repeat it. */
  read?: true;
  /** The topology the router has, as [epoch, version]. */
  tv?: [number, number];
}

export interface Topology {
  epoch: number;
  version: number;
  /** The object was destroyed. Its epoch is kept so that old nodes stay fenced. */
  destroyed?: boolean;
  leader: { name: string; region: Region };
  copies: { name: string; region: Region }[];
}

/** The order of topologies: a new epoch, then a new leader, then a change by that leader. */
export const topoOrder = (t: Topology): [number, number, number] => [t.epoch, t.leader.name ? names.parse(t.leader.name).gen : -1, t.version];
export function newer(a: Topology, b: Topology | null): boolean {
  if (!b) return true;
  const [x, y] = [topoOrder(a), topoOrder(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

const enc = (s: string) => encodeURIComponent(s);

// Node names encode object, role and region, e.g. "TicketSale:show-7/3/copy/eu/2".
export const names = {
  /** Name of an object: its definition, plus an id unless it is the definition's one unnamed object. */
  object(cls: string, id = ""): string {
    if (typeof id !== "string" || id.length > 256) throw new ElasticError("bad_argument", "an object id is a string of at most 256 characters");
    try {
      return id === "" ? enc(cls) : `${enc(cls)}:${enc(id)}`;
    } catch {
      throw new ElasticError("bad_argument", "an object id must be well-formed Unicode");
    }
  },
  directory: (obj: string, home: Region) => `${obj}/dir/${home}`,
  leader: (obj: string, epoch: number, region: Region, gen: number) => `${obj}/${epoch}/leader/${region}/${gen}`,
  copy: (obj: string, epoch: number, region: Region, n: number) => `${obj}/${epoch}/copy/${region}/${n}`,
  /** `obj` is the object's full name; `cls` and `id` are its decoded parts. `gen` counts leaders, or copies. */
  parse(name: string): { obj: string; cls: string; id: string; role: "directory" | "leader" | "copy"; region: Region; epoch: number; gen: number } {
    const p = name.split("/");
    const [cls, id = ""] = p[0]!.split(":").map(decodeURIComponent) as [string, string?];
    const who = { obj: p[0]!, cls, id };
    if (p[1] === "dir") return { ...who, role: "directory", region: p[2]!, epoch: 0, gen: 0 };
    return { ...who, role: p[2] as "leader" | "copy", region: p[3]!, epoch: Number(p[1]), gen: Number(p[4]) };
  },
  regionOf(name: string): Region {
    const p = name.split("/");
    return p[1] === "dir" ? p[2]! : p[3]!;
  },
};

export const clone: <T>(v: T) => T = (v) => structuredClone(v);
