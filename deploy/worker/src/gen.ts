/**
 * The load generator. It runs inside a Worker that a placement hint pins to a
 * region, and calls the object from there, as an application's front end would.
 *
 * `lanes` loops share one schedule of `rate` calls a second. A call that
 * starts late because all lanes are busy is measured twice: `service` from
 * when it was sent, `response` from when it was due. Only the second one shows
 * a queue, so quote it for anything near saturation.
 */
import { ElasticError } from "@elastic-objects/runtime";
import { type Env, LIMITS } from "./env.js";
import { Meter } from "./guard.js";
import { type Kind, callMethod } from "./kinds.js";

export interface Plan {
  kind: Kind;
  id: string;
  region: string;
  /** Method to weight, e.g. { stock: 5, buy: 4, addTickets: 1 }. */
  mix: Record<string, number>;
  rate: number;
  seconds: number;
  lanes?: number;
  /** Prefix of user ids and keys: unique per request. */
  tag: string;
  /** Send an idempotency key with every write. */
  keyed?: boolean;
  /** Return the end time of every call that succeeded, to find pauses. */
  trace?: boolean;
}

/** Counts per bucket of 5%: merges across generators, and percentiles are good to 5%. */
export type Hist = Record<number, number>;
const bucket = (ms: number) => (ms < 1 ? 0 : 1 + Math.floor(Math.log(ms) / Math.log(1.05)));
const add = (h: Hist, ms: number) => (h[bucket(ms)] = (h[bucket(ms)] ?? 0) + 1);

export async function generate(env: Env, plan: Plan) {
  const seconds = Math.min(LIMITS.genSeconds, plan.seconds);
  const total = Math.min(LIMITS.genOps, Math.ceil(plan.rate * seconds));
  const lanes = Math.max(1, Math.min(LIMITS.lanes, plan.lanes ?? 6));
  if (!(total > 0)) throw new ElasticError("bad_argument", "rate and seconds must be above 0");
  const weights = Object.entries(plan.mix);
  const sum = weights.reduce((n, [, w]) => n + w, 0);
  const pick = () => {
    let x = Math.random() * sum;
    for (const [op, w] of weights) if ((x -= w) < 0) return op;
    return weights[0]![0];
  };

  const meter = new Meter(env, Math.min(500, Math.ceil(plan.rate)));
  const ops: Record<string, { ok: number; refused: number; service: Hist; response: Hist }> = {};
  const errors: Record<string, number> = {};
  const examples: string[] = [];
  const tickets: number[] = [];
  const trace: number[] = [];
  let unknownBuys = 0;
  let spent = 0;
  let unknownSpend = 0;
  let acked = { join: 0, note: 0, minted: 0 };
  let unknown = { join: 0, note: 0, minted: 0 };
  let next = 0;
  let stopped: string | null = null;
  const start = Date.now();
  const end = start + seconds * 1000;

  const lane = async () => {
    while (!stopped) {
      const i = next++;
      if (i >= total) return;
      const due = start + (i * 1000) / plan.rate;
      if (due > Date.now()) await new Promise((r) => setTimeout(r, due - Date.now()));
      if (Date.now() >= end) return;
      if (!(await meter.take())) return void (stopped = meter.refused);
      const op = pick();
      const cents = 1 + (i % 24);
      const args = op === "addTickets" ? { n: 1 } : op === "refill" ? { cents: 100 } : op === "spend" ? { cents } : { userId: `${plan.tag}-${i}` };
      const write = op !== "stock" && op !== "left";
      const t = Date.now();
      const o = (ops[op] ??= { ok: 0, refused: 0, service: {}, response: {} });
      try {
        const r = await callMethod(env, plan.kind, plan.id, plan.region, op, args, plan.keyed && write ? `${plan.tag}-${i}` : undefined);
        const now = Date.now();
        o.ok++;
        add(o.service, now - t);
        add(o.response, now - due);
        if (plan.trace) trace.push(now);
        if (op === "buy") r.soldOut ? o.refused++ : tickets.push(r.ticketId);
        else if (op === "spend") r.ok ? (spent += cents) : o.refused++;
        else if (op === "addTickets") acked.minted += 1;
        else if (op === "refill") acked.minted += 100;
        else if (op === "join" || op === "note") acked[op]++;
      } catch (e: any) {
        const x = ElasticError.from(e);
        const ran = x ? x.ran : e?.overloaded ? "no" : "unknown";
        const code = `${op}:${x ? x.code : e?.overloaded ? "overloaded" : "platform"}:${ran}`;
        errors[code] = (errors[code] ?? 0) + 1;
        if (examples.length < 5) examples.push(`${op}: ${String(e?.message ?? e).slice(0, 200)}`);
        if (ran === "unknown") {
          if (op === "buy") unknownBuys++;
          else if (op === "spend") unknownSpend += cents;
          else if (op === "addTickets") unknown.minted += 1;
          else if (op === "refill") unknown.minted += 100;
          else if (op === "join" || op === "note") unknown[op]++;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  const sent = Object.values(ops).reduce((n, o) => n + o.ok, 0) + Object.values(errors).reduce((a, b) => a + b, 0);
  return { region: plan.region, offered: plan.rate, planned: total, sent, start, ms: Date.now() - start, stopped, guardLeases: meter.leases, ops, errors, examples, tickets, unknownBuys, spent, unknownSpend, acked, unknown, ...(plan.trace ? { trace } : {}) };
}
