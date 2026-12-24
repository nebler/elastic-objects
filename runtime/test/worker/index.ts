/** Test worker: the runtime hosting TicketSale and Register as real Durable Objects. */
import { elasticObject } from "../../src/do.js";
import { TicketSale } from "../../examples/ticket-sale.js";
import { Register } from "../objects.js";

const opts = (env: any) => ({
  latency: { scale: Number(env.LATENCY_SCALE ?? 0.1) },
  config: { cpuMs: { read: 0.2, merge: 0.2, exclusive: 0.2, escrow: 0.2, gossip: 0 }, spawnOpsPerSec: 5, leaderCooldownMs: 1000 },
});

export const TicketSaleDO = elasticObject(TicketSale, "TICKETS", opts);
export const RegisterDO = elasticObject(Register, "REGISTER", opts);
/** Copies that keep their deltas for long, to test that a restart does not lose them. */
export const SlowGossipDO = elasticObject(TicketSale, "SLOW", (env) => ({ ...opts(env), config: { ...opts(env).config, gossipMs: 1500, retireAfterMs: 60_000 } }));
/** Refuses callers without the secret. */
export const LockedDO = elasticObject(TicketSale, "LOCKED", (env) => ({ ...opts(env), secret: "s3cret" }));

export default {
  async fetch() {
    return new Response("test worker");
  },
};
