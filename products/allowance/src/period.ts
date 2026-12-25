/** Fixed windows: every so many ms since 1970, or calendar months in UTC. */
export type Refill = { everyMs: number } | { every: "month" };

export function periodAt(refill: Refill, now: number): { n: number; endsAt: number } {
  if ("everyMs" in refill) {
    if (!Number.isSafeInteger(refill.everyMs) || refill.everyMs < 1000) throw new Error("allowance:bad_request: everyMs must be a whole number of at least 1000");
    const n = Math.floor(now / refill.everyMs);
    return { n, endsAt: (n + 1) * refill.everyMs };
  }
  if (refill.every !== "month") throw new Error('allowance:bad_request: refill is { everyMs } or { every: "month" }');
  const d = new Date(now);
  const n = d.getUTCFullYear() * 12 + d.getUTCMonth();
  return { n, endsAt: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1) };
}
