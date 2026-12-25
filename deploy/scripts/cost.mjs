/**
 * What a run costs, from Cloudflare's list prices. Arithmetic, not a bill.
 * Prices read on 2026-12-25 from
 *   https://developers.cloudflare.com/workers/platform/pricing/
 *   https://developers.cloudflare.com/durable-objects/platform/pricing/
 */
export const PRICES = {
  planPerMonth: 5,
  workerRequestsPerM: 0.3,
  workerCpuMsPerM: 0.02,
  doRequestsPerM: 0.15,
  doGbSecondsPerM: 12.5,
  rowsWrittenPerM: 1,
  rowsReadPerM: 0.001,
  /** Billed for every object that is awake, whatever it uses. */
  gbPerObject: 0.128,
};
/** What the paid plan includes per month, for the whole account. */
export const INCLUDED = { workerRequests: 10e6, workerCpuMs: 30e6, doRequests: 1e6, doGbSeconds: 400e3, rowsWritten: 50e6, rowsRead: 25e9 };

/**
 * `u`: ops, writes, seconds, objects awake on average, generator requests.
 * The factors come from the simulator and are rounded up (runtime/README.md, Cost of the
 * typed API: at most 1.25 messages per op and 1.7 rows per write). Doubled here.
 */
export function usage(u) {
  return {
    workerRequests: u.genRequests,
    workerCpuMs: u.ops * 1,
    doRequests: u.ops * 2.5 + u.seconds * u.objects * 2,
    doGbSeconds: u.seconds * u.objects * PRICES.gbPerObject,
    // Every awake elastic node writes an alarm row each 5 s, and gossip commits on the leader.
    rowsWritten: u.writes * 3.4 + (u.seconds / 5) * u.objects + u.seconds * 20,
    rowsRead: u.ops * 0.1 + 100_000,
  };
}
export function dollars(x) {
  const m = 1e6;
  const items = {
    "Worker requests": (x.workerRequests / m) * PRICES.workerRequestsPerM,
    "Worker CPU": (x.workerCpuMs / m) * PRICES.workerCpuMsPerM,
    "Durable Object requests": (x.doRequests / m) * PRICES.doRequestsPerM,
    "Durable Object duration": (x.doGbSeconds / m) * PRICES.doGbSecondsPerM,
    "Rows written": (x.rowsWritten / m) * PRICES.rowsWrittenPerM,
    "Rows read": (x.rowsRead / m) * PRICES.rowsReadPerM,
  };
  return { items, total: Object.values(items).reduce((a, b) => a + b, 0) };
}

/** An upper bound for a stage: its op cap, all of it writes at the worst share, all objects awake all the time. */
export function stageCost(stage) {
  const x = usage({ ops: stage.maxOps, writes: stage.maxOps * 0.6, seconds: stage.armMinutes * 60, objects: stage.objectsAwake, genRequests: 5_000 });
  return { usage: x, ...dollars(x) };
}
const n = (v) => Math.round(v).toLocaleString("en-US");
export function costTable(stages) {
  const names = Object.keys(stages);
  const c = names.map((s) => stageCost(stages[s]));
  const rows = [
    ["", ...names],
    ["Cap: calls to objects", ...names.map((s) => n(stages[s].maxOps))],
    ["Cap: minutes", ...names.map((s) => stages[s].armMinutes)],
    ["Objects awake (assumed)", ...names.map((s) => stages[s].objectsAwake)],
    ...[["Worker requests", "workerRequests"], ["Worker CPU, ms", "workerCpuMs"], ["Durable Object requests", "doRequests"], ["Duration, GB-s", "doGbSeconds"], ["Rows written", "rowsWritten"]].map(([t, k]) => [t, ...c.map((x) => n(x.usage[k]))]),
    ...Object.keys(c[0].items).map((k) => [`$ ${k}`, ...c.map((x) => x.items[k].toFixed(3))]),
    ["**$ total at list price**", ...c.map((x) => `**${x.total.toFixed(2)}**`)],
    ["Share of the largest monthly allowance used", ...c.map((x) => `${Math.round(100 * Math.max(...Object.entries(INCLUDED).map(([k, v]) => x.usage[k] / v)))}%`)],
  ];
  return rows.map((r, i) => `| ${r.join(" | ")} |${i === 0 ? `\n|${"---|".repeat(r.length)}` : ""}`).join("\n");
}
