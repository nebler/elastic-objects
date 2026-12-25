/** P. The object of products/allowance, as it was when the bench ran: with hold records, receipts, idempotent settlement and expiry. */
import { Allowance } from "../../../products/allowance/src/allowance.js";
import type { Dialect } from "./elastic.js";

export const product: Dialect = {
  def: Allowance.core,
  params: (b) => ({ amount: b.units * 100 }), // it counts micro-dollars
  reserve: (r) => ({ op: "reserve", key: `reserve:${r.id}.${r.key}`, args: { token: `${r.id}.${r.key}`, call: "bench", amount: r.est * 100, ttlMs: 600_000 } }),
  admitted: (o) => (o.threw === undefined ? "ok" : o.threw.includes("allowance:exhausted") ? "refused" : "error"),
  settle: (r, hold) => ({ op: "settle", args: { items: [{ hold: (hold as { hold: string }).hold, used: r.actual * 100 }] } }),
  settled: (v) => (v as { status: string }[])[0]?.status !== "unknown_hold",
};
