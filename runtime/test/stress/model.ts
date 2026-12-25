/**
 * The reference: the same object as a few lines of ordinary sequential code.
 *
 * A state of the object names the calls that ran. `check` runs those calls on
 * this model and compares every field. So it finds lost and doubled writes,
 * units that do not add up, and an order of exclusive calls that no sequential
 * object could have produced. It holds for the final state, and as well for
 * what any single node knows at any moment, because writes travel in cuts.
 */
import { type Args, type Look, bucket } from "./object.js";

export interface Call {
  op: string;
  args: Args;
}

/** Results of the exclusive calls that ran, by id. */
export type Replayed = Map<string, { n: number; owner?: string | null }>;

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (x: any): any => (Array.isArray(x) || typeof x !== "object" || x === null ? x : Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])));

export function check(seen: Look, calls: ReadonlyMap<string, Call>, created: number, problem: (what: string) => void): Replayed {
  const want = { hits: 0, amount: 0, top: 0, votes: {} as Record<string, number>, units: created, cents: 3 * created };
  const order: { id: string; n: number }[] = [];
  const numbers = new Set<number>();
  const takers = new Map<string, number>();
  for (const [id, marks] of Object.entries(seen.runs)) {
    const call = calls.get(id);
    if (!call) {
      problem(`${id} ran, and nobody sent it`);
      continue;
    }
    if (marks.length !== 1) problem(`${id} (${call.op}) ran ${marks.length} times: ${marks}`);
    const { op, args } = call;
    const [run, n] = marks[0]!.split(":");
    numbers.add(Number(run));
    if (n) order.push({ id, n: Number(n) });
    want.hits++;
    want.amount += args.amount;
    want.top = Math.max(want.top, args.amount);
    want.votes[bucket(args.amount)] = (want.votes[bucket(args.amount)] ?? 0) + args.qty;
    const units = op === "buy" || op === "grab" ? -args.qty : op === "refund" || op === "mint" ? args.qty : 0;
    want.units += units;
    want.cents += 3 * units;
    if (units < 0) takers.set(id, args.qty);
  }

  // One order of the exclusive calls, without gaps, and each saw what those before it did.
  order.sort((a, b) => a.n - b.n);
  const results: Replayed = new Map();
  const claims: NonNullable<Look["claims"]> = {};
  order.forEach(({ id, n }, i) => {
    if (n !== i + 1) return void (i === 0 || order[i - 1]!.n === n || order[i - 1]!.n === i ? problem(`exclusive call number ${i + 1} is ${n === i ? "there twice" : "missing"} (${id} is number ${n})`) : undefined);
    const { op, args } = calls.get(id)!;
    const had = claims[args.slot];
    if (op === "claim" && (!had || had.owner === id)) claims[args.slot] = { owner: id, times: args.qty };
    if (op === "free") delete claims[args.slot];
    results.set(id, { n, ...(op === "claim" && { owner: had?.owner ?? id }), ...(op === "free" && { owner: had?.owner ?? null }) });
  });
  if (seen.n !== order.length) problem(`${order.length} exclusive calls ran, and the register says ${seen.n}`);

  // Each serial went to one call, and each call got as many as it asked for.
  const got = new Map<string, number>();
  for (const [serial, ids] of Object.entries(seen.sold)) {
    if (ids.length !== 1) problem(`serial ${serial} went to ${ids}`);
    for (const id of ids) got.set(id, (got.get(id) ?? 0) + 1);
  }
  for (const [id, n] of takers) if (got.get(id) !== n) problem(`${id} took ${n}, and ${got.get(id) ?? 0} serials name it`);
  for (const id of got.keys()) if (!takers.has(id)) problem(`${id} has serials, and did not run`);

  if (seen.hits === undefined) return results; // hand-written joins: no other fields
  for (const f of ["hits", "amount", "top", "votes"] as const) if (!same(seen[f], want[f])) problem(`${f}: ${JSON.stringify(seen[f])} instead of ${JSON.stringify(want[f])}`);
  // A node may hear of a take before it hears of the put that made it possible. Then it shows 0.
  for (const f of ["units", "cents"] as const) if (seen[f] !== Math.max(0, want[f])) problem(`${f} left: ${seen[f]} instead of ${want[f]}`);
  if (!same(seen.claims, claims)) problem(`claims: ${JSON.stringify(seen.claims)} instead of ${JSON.stringify(claims)}`);
  const feed = seen.feed!;
  if (feed.length + seen.trimmed! !== want.hits) problem(`${feed.length} records kept and ${seen.trimmed} dropped, of ${want.hits}`);
  if (new Set(feed).size !== feed.length || feed.some((x) => !numbers.has(x))) problem("a record is there twice, or without its run");
  return results;
}
