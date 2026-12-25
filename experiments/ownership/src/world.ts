/** The runtime's simulator, unmodified, with the policy off so that every run has the nodes we name. Adds late duplicates and a region that is cut off. */
import type { ElasticDef } from "../../../runtime/src/core/define.js";
import { PROTOCOL, seal } from "../../../runtime/src/core/envelope.js";
import { within } from "../../../runtime/src/core/clock.js";
import { Leader } from "../../../runtime/src/core/leader.js";
import { type Config, type DeepPartial, type Outcome, names } from "../../../runtime/src/core/node.js";
import { type SimOptions, SimWorld } from "../../../runtime/src/core/sim.js";

export const RTT: Record<string, number> = {
  "us-east|us-west": 65, "us-east|eu": 80, "us-east|asia": 150, "us-east|sa": 120, "us-west|eu": 140,
  "us-west|asia": 105, "us-west|sa": 175, "eu|asia": 210, "eu|sa": 190, "asia|sa": 260,
  // The sixth region is not in the runtime's table: these are my assumptions.
  "us-east|au": 200, "us-west|au": 140, "eu|au": 250, "asia|au": 100, "sa|au": 300,
};

export interface WorldOptions {
  regions: string[];
  seed?: number;
  config?: DeepPartial<Config>;
  sim?: Omit<SimOptions, "seed" | "config" | "latency" | "fault">;
  /** Chance that a message, or its answer, is lost. */
  loss?: number;
  /** Chance that a request is delivered a second time, up to `lateMs` later. */
  dup?: number;
  lateMs?: number;
}

/** Copies are started by hand, stay, and the leader moves only when told to. */
const STILL: DeepPartial<Config> = { spawnOpsPerSec: 1e12, retireAfterMs: 1e15, scaleUpUtil: 1e9, scaleDownUtil: -1, leaderMinOpsPerSec: 1e12, copyDeadMs: 1e12 };

export class Failed extends Error {
  constructor(readonly code: string, readonly ran: "no" | "unknown") {
    super(`${code} (ran: ${ran})`);
  }
}

export class World {
  readonly sim: SimWorld;
  readonly cut = new Set<string>();
  loss: number;
  dup: number;
  dups = 0;

  constructor(def: ElasticDef, readonly o: WorldOptions) {
    this.loss = o.loss ?? 0;
    this.dup = o.dup ?? 0;
    this.sim = new SimWorld(def, {
      ...o.sim,
      seed: o.seed,
      latency: { regions: o.regions, rttMs: RTT },
      config: { ...STILL, home: o.regions[0]!, ...o.config },
      fault: ({ from, to }) => {
        const there = names.regionOf(to);
        if (from !== there && (this.cut.has(from) || this.cut.has(there))) return "request";
        if (!this.loss) return null;
        const x = this.sim.rand();
        return x < this.loss / 2 ? "request" : x < this.loss ? "reply" : null;
      },
    });
    const real = this.sim.net.call.bind(this.sim.net);
    this.sim.net.call = async (from, to, method, args) => {
      if (this.dup && this.sim.rand() < this.dup) {
        this.dups++;
        const late = structuredClone(args);
        void this.sim.clock.sleep(this.sim.rand() * (o.lateMs ?? 500)).then(() => real(from, to, method, late)).catch(() => {});
      }
      return real(from, to, method, args);
    };
  }

  get clock() {
    return this.sim.clock;
  }

  async start(id: string, copies: number, at?: string): Promise<{ leader: string; copies: { name: string; region: string }[] }> {
    const c = this.sim.client.get(id);
    await c.create({});
    if (at && at !== this.sim.config.home) await c.moveLeader(at);
    const leader = (await c.topology(true))!.leader.name;
    for (let k = 0; k < copies; k++) for (const r of this.o.regions) await (this.sim.nodes.get(leader) as Leader).spawnCopy(r);
    const t = (await c.topology(true))!;
    return { leader: t.leader.name, copies: t.copies };
  }

  /** What a router does once it has chosen a node. Throws `Failed`. */
  async send<T>(from: string, to: string, op: string, args: unknown, ms = 5000): Promise<T> {
    let out: Outcome;
    try {
      out = await within(this.clock, ms, this.sim.net.call<Outcome>(from, to, "op", seal({ op, args, origin: from }, { p: PROTOCOL })), op);
    } catch {
      throw new Failed("unreachable", "unknown");
    }
    if (!out.ok) throw new Failed(out.code, out.ran);
    return out.value as T;
  }
}
