/**
 * Tips are taken where they land: one durable record per key, so a repeat (same
 * region) counts once. Each region's tip total only grows. One home region pays
 * out: `paid` and the answer of every payout key live in one record there, so a
 * cent is paid once and a repeated payout gets the same answer.
 *
 * Regions exchange views {totals, paid}. Both only grow, so views join by max,
 * and every view keeps sum(totals) >= paid.
 */
import type { Make, Node } from "@kit/plain";
import type { Region } from "@kit/world";

const HOME: Region = "us-east";
const GOSSIP_MS = 500;
/** A peer's report older than this is too old to answer from (the task allows 5 s). */
const FRESH_MS = 4500;
const PAYOUTS = "payouts";

interface View { totals: Partial<Record<Region, number>>; paid: number }
/** `at`: when the sender read the view. */
interface Report extends View { at: number }
interface Payouts extends View { byKey: Record<string, number> }
type Msg =
  | { type: "report"; report: Report }
  | { type: "ask" }
  | { type: "payout"; key: string };

export const object: Make = (node: Node) => {
  const peers = node.regions.filter((r) => r !== node.region);
  const tips = new Set<string>();
  const view: View = { totals: {}, paid: 0 };
  /** The newest `at` heard directly from each peer since this process started. */
  const heard: Partial<Record<Region, number>> = {};

  const join = (v: View) => {
    for (const r of node.regions) {
      const n = v.totals[r];
      if (n !== undefined) view.totals[r] = Math.max(view.totals[r] ?? 0, n);
    }
    view.paid = Math.max(view.paid, v.paid);
  };
  const hear = (from: Region, report: Report) => {
    join(report);
    heard[from] = Math.max(heard[from] ?? -Infinity, report.at);
  };
  const report = (): Report => ({ at: node.now(), totals: { ...view.totals }, paid: view.paid });
  const sum = (v: View) => node.regions.reduce((s, r) => s + (v.totals[r] ?? 0), 0);

  /** Call only when the tip is on disk. */
  const count = (key: string, cents: number) => {
    if (tips.has(key)) return;
    tips.add(key);
    view.totals[node.region] = (view.totals[node.region] ?? 0) + cents;
  };

  const staleSince = (limit: number) => peers.filter((r) => (heard[r] ?? -Infinity) < limit);
  const ask = (regions: Region[], timeoutMs: number) =>
    Promise.all(
      regions.map((r) =>
        node.send(r, { type: "ask" } satisfies Msg, timeoutMs).then(
          (rep: Report) => hear(r, rep),
          () => {},
        ),
      ),
    );

  async function payoutAtHome(key: string): Promise<{ cents: number; report: Report }> {
    const before = (await node.kv.get(PAYOUTS)).value as Payouts | undefined;
    const done = before?.byKey[key];
    if (done !== undefined) return { cents: done, report: report() };

    const start = node.now();
    await ask(peers, 1000);
    const stale = staleSince(start - FRESH_MS);
    if (stale.length) throw new Error(`cannot pay out: no recent total from ${stale.join(", ")}`);

    for (;;) {
      const { value, version } = await node.kv.get(PAYOUTS);
      const rec: Payouts = value ?? { totals: {}, paid: 0, byKey: {} };
      let cents = rec.byKey[key];
      if (cents === undefined) {
        join(rec);
        cents = Math.max(0, sum(view) - rec.paid);
        const next: Payouts = {
          totals: { ...view.totals },
          paid: rec.paid + cents,
          byKey: { ...rec.byKey, [key]: cents },
        };
        if (!(await node.kv.cas(PAYOUTS, version, next))) continue;
        join(next);
      }
      return { cents, report: report() };
    }
  }

  async function gossip() {
    for (;;) {
      for (const r of peers) {
        node.send(r, { type: "report", report: report() } satisfies Msg, 2000).catch(() => {});
      }
      await node.sleep(GOSSIP_MS);
    }
  }

  return {
    async start() {
      const keys = await node.kv.list("tip:");
      await Promise.all(keys.map(async (k) => count(k.slice(4), (await node.kv.get(k)).value as number)));
      if (node.region === HOME) {
        const rec = (await node.kv.get(PAYOUTS)).value as Payouts | undefined;
        if (rec) join(rec);
      }
      void gossip();
    },

    async call(op, args, ctx) {
      if (op === "jar") {
        const limit = node.now() - FRESH_MS;
        const stale = staleSince(limit);
        if (stale.length) await ask(stale, 1000);
        if (staleSince(node.now() - FRESH_MS).length) throw new Error("jar: what this region knows is too old");
        return { cents: sum(view) - view.paid };
      }
      const key = ctx.key;
      if (key === undefined) throw new Error(`${op} needs a key`);
      if (op === "tip") {
        const cents: number = args.cents;
        if (!Number.isInteger(cents) || cents < 1 || cents > 500) throw new Error("cents must be 1 to 500");
        if (!tips.has(key)) {
          // false: an earlier attempt of this call has written it already
          await node.kv.cas(`tip:${key}`, 0, cents);
          count(key, cents);
        }
        return { ok: true };
      }
      if (op === "payout") {
        if (node.region === HOME) return { cents: (await payoutAtHome(key)).cents };
        const res = await node.send(HOME, { type: "payout", key } satisfies Msg, 2500);
        hear(HOME, res.report);
        return { cents: res.cents };
      }
      throw new Error(`unknown operation ${op}`);
    },

    async message(from, msg: Msg) {
      if (msg.type === "report") return void hear(from, msg.report);
      if (msg.type === "ask") return report();
      if (node.region !== HOME) throw new Error("only the home region pays out");
      return payoutAtHome(msg.key);
    },
  };
};
