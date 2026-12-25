/**
 * Tip jar.
 *
 * - Each region accepts tips on its own: one durable record per caller key, so
 *   a repeat cannot count twice. A region's total only grows.
 * - One region (the bank) keeps, in ONE key, how much of each region's total has
 *   been paid out and what each payout key was answered. A payout pays the
 *   growth of the totals beyond `paid`, so a cent is paid once even if the
 *   totals it was given are old.
 * - Every region pulls the others' totals and `paid` in the background. `jar`
 *   answers from that copy, and refuses if the copy is too old.
 */
import type { Make } from "@kit/plain";
import type { Region } from "@kit/world";

const BANK: Region = "us-east";
/** How often a region pulls from the others. */
const PULL_EVERY = 500;
/** A copy older than this is not used to answer `jar`: reads may be 5 s behind. */
const MAX_AGE = 4500;

type Sums = Record<Region, number>;
interface Bank {
  paid: Sums;
  /** "k:" + payout key -> cents it sent to the bank. */
  done: Record<string, number>;
}

export const object: Make = (node) => {
  const me = node.region;
  const zero = (): Sums => ({ "us-east": 0, eu: 0, asia: 0 });
  const others = node.regions.filter((r) => r !== me);

  /** The newest that this process knows. Both only grow. */
  const totals = zero();
  const paid = zero();
  /** When the last answered pull from each region was sent. */
  const heard: Record<Region, number> = { "us-east": -Infinity, eu: -Infinity, asia: -Infinity };

  const raise = (into: Sums, from: Partial<Sums>) => {
    for (const r of node.regions) into[r] = Math.max(into[r], from[r] ?? 0);
  };

  const readBank = async () => {
    const e = await node.kv.get("bank");
    const bank: Bank = e.value ?? { paid: zero(), done: {} };
    return { bank, version: e.version };
  };

  async function pull(from: Region, timeoutMs: number): Promise<void> {
    const sent = node.now();
    const state: { total: number; paid?: Sums } = await node.send(from, { type: "state" }, timeoutMs);
    totals[from] = Math.max(totals[from], state.total);
    if (state.paid) raise(paid, state.paid);
    heard[from] = Math.max(heard[from], sent);
  }

  async function tip(cents: unknown, key: string) {
    if (typeof cents !== "number" || !Number.isInteger(cents) || cents < 1 || cents > 500) {
      throw new Error("cents must be a whole number from 1 to 500");
    }
    // Fails if the key is there already: then this tip has been counted.
    if (await node.kv.cas(`tip:${key}`, 0, cents)) totals[me] += cents;
    return { ok: true };
  }

  async function jar() {
    const stale = () => others.filter((r) => node.now() - heard[r] > MAX_AGE);
    // Just after a start there is no copy yet: fetch one.
    await Promise.all(stale().map((r) => pull(r, 1000).catch(() => {})));
    if (stale().length) throw new Error("cannot see the other regions");
    let cents = 0;
    for (const r of node.regions) cents += Math.max(0, totals[r] - paid[r]);
    return { cents };
  }

  /** Only at the bank. */
  async function payOut(key: string): Promise<{ cents: number; paid: Sums }> {
    const id = `k:${key}`;
    const before = (await readBank()).bank;
    if (Object.hasOwn(before.done, id)) return { cents: before.done[id]!, paid: before.paid };

    // Every region must answer: a tip older than 5 s may not be left out.
    await Promise.all(others.map((r) => pull(r, 1000)));
    const seen = { ...totals };

    for (;;) {
      const { bank, version } = await readBank();
      if (Object.hasOwn(bank.done, id)) return { cents: bank.done[id]!, paid: bank.paid };
      let cents = 0;
      for (const r of node.regions) {
        const upTo = Math.max(bank.paid[r], seen[r]);
        cents += upTo - bank.paid[r];
        bank.paid[r] = upTo;
      }
      bank.done[id] = cents;
      if (await node.kv.cas("bank", version, bank)) {
        raise(paid, bank.paid);
        return { cents, paid: bank.paid };
      }
    }
  }

  return {
    async start() {
      const keys = await node.kv.list("tip:");
      const tips = await Promise.all(keys.map((k) => node.kv.get(k)));
      for (const t of tips) totals[me] += t.value as number;
      if (me === BANK) raise(paid, (await readBank()).bank.paid);

      void (async () => {
        for (;;) {
          for (const r of others) void pull(r, 2000).catch(() => {});
          await node.sleep(PULL_EVERY);
        }
      })();
    },

    async call(op, args, ctx) {
      if (op === "jar") return jar();
      if (ctx.key === undefined) throw new Error(`${op} needs a key`);
      if (op === "tip") return tip(args?.cents, ctx.key);
      if (op === "payout") {
        const answer = me === BANK ? await payOut(ctx.key) : await node.send(BANK, { type: "payout", key: ctx.key }, 3000);
        raise(paid, answer.paid);
        return { cents: answer.cents };
      }
      throw new Error(`no such operation: ${op}`);
    },

    async message(_from, msg) {
      if (msg.type === "state") return { total: totals[me], ...(me === BANK && { paid }) };
      if (msg.type === "payout" && me === BANK) return payOut(msg.key);
      throw new Error("unknown message");
    },
  };
};
