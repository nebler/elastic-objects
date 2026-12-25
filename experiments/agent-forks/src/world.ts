/**
 * The two hosts, on one virtual clock and with the same kinds of fault.
 *
 *  elastic  the unmodified runtime: copies in the regions, lost messages, node crashes, leader moves
 *  plain    `examples/agent-swarm/plain.ts`, one object in us-east. That file loses no message and ignores
 *           keys. Here it gets what an ordinary author would add: a table of keys, lost messages, short outages
 */
import { SimWorld } from "../../../runtime/src/core/sim.js";
import { typedClient } from "../../../runtime/src/core/typed.js";
import { type CallOptions, type Elastic, ElasticError } from "../../../runtime/src/index.js";
import { SWARM_CONFIG } from "../../../examples/agent-swarm/config.js";
import { PlainObject } from "../../../examples/agent-swarm/plain.js";

export type Mode = "plain" | "elastic";
export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
export const LOSS = 0.02;
const CRASH_EVERY_MS = 8000;
const MOVE_EVERY_MS = 20_000;
/** Copies in every region: 40 agents are too few for the default threshold of 10 calls a second. */
const CONFIG = { ...SWARM_CONFIG, spawnOpsPerSec: 2, retireAfterMs: 20_000 };

export type Send = (region: string, op: string, args: unknown, opts?: CallOptions) => Promise<any>;

export interface World {
  sim: SimWorld;
  send: Send;
  create(params: unknown): Promise<void>;
  /** End the faults, so that the books can be read. */
  calm(): Promise<void>;
  audit(): Promise<{ state: any; quantities: any; consistent: boolean }>;
}

export function makeWorld(def: Elastic, mode: Mode, seed: number, faults = true): World {
  let on = false;
  const sim: SimWorld = new SimWorld(def.core, {
    seed,
    jitter: 0.5,
    config: CONFIG,
    fault: () => (on && sim.rand() < LOSS ? (sim.rand() < 0.5 ? "request" : "reply") : null),
  });
  const { clock, rand } = sim;
  const every = async (ms: number, f: () => void) => {
    while (on) {
      await clock.sleep(ms * (0.5 + rand()));
      if (on) f();
    }
  };

  if (mode === "elastic") {
    const client = typedClient(def, sim.client);
    return {
      sim,
      send: (region, op, args, opts) => (client.get("b", { region }) as any)[op](args, opts),
      async create(params) {
        await client.create("b", params);
        if (!(on = faults)) return;
        void every(CRASH_EVERY_MS, () => {
          const names = [...sim.nodes.keys()];
          if (names.length) sim.crash(names[Math.floor(rand() * names.length)]!, rand() * 500);
        });
        void every(MOVE_EVERY_MS, () => void client.admin("b").moveLeader(REGIONS[Math.floor(rand() * 5)]!).catch(() => {}));
      },
      async calm() {
        on = false;
        await clock.sleep(15_000);
      },
      audit: async () => (await client.admin("b").audit())!,
    };
  }

  const plain = new PlainObject(def, { clock, rand, latency: sim.latency, config: sim.config, jitter: 0.5 });
  const keys = new Map<string, { call: string; answer: Promise<unknown> }>();
  let downUntil = 0;
  const lost = (what: string) => new ElasticError("unreachable", what, "unknown");
  return {
    sim,
    async send(region, op, args, opts) {
      const fate = on && rand() < LOSS ? (rand() < 0.5 ? "request" : "reply") : null;
      if (fate === "request" || clock.now() < downUntil) {
        await clock.sleep(sim.latency.oneWayMs(region, "us-east"));
        throw lost("lost request");
      }
      const run = () => plain.call(region, op, args);
      let answer: Promise<unknown>;
      if (opts?.key === undefined) answer = run();
      else {
        const call = JSON.stringify([op, args]);
        const had = keys.get(opts.key);
        if (had && had.call !== call) {
          await clock.sleep(2 * sim.latency.oneWayMs(region, "us-east"));
          throw new ElasticError("bad_argument", "this key was used for another call", "no");
        }
        if (had) await clock.sleep(2 * sim.latency.oneWayMs(region, "us-east"));
        answer = had?.answer ?? run();
        if (!had) keys.set(opts.key, { call, answer });
      }
      const value = await answer;
      if (fate === "reply") throw lost("lost reply");
      return structuredClone(value);
    },
    async create(params) {
      plain.reset(params);
      if (!(on = faults)) return;
      void every(CRASH_EVERY_MS, () => (downUntil = clock.now() + rand() * 500));
    },
    async calm() {
      on = false;
      await clock.sleep(15_000);
    },
    audit: async () => ({ ...plain.audit(), consistent: true }),
  };
}
