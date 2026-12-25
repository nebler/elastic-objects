/**
 * Everything at once: callers in five regions, crashes, lost messages, leader
 * moves, callers who die, repeat, come too late or cost more than they said.
 * `SEEDS=100` for more, `FROM=n` for the first seed.
 */
import { expect, test } from "vitest";
import type { Entry, Receipt } from "../src/allowance.js";
import type { Settled } from "../src/client.js";
import { REGIONS, world } from "./world.js";

interface Call { token: string; amount: number; used?: number; settled?: Settled; released?: Settled }

async function chaos(seed: number) {
  let faults = false;
  const x = world({
    seed,
    config: { opTimeoutMs: 4000, rpcTimeoutMs: 1000 },
    fault: (m) => (faults && m.method !== "topology" && x.w.rand() < 0.03 ? (x.w.rand() < 0.5 ? "request" : "reply") : null),
  });
  const { w } = x;
  const rnd = (a: number, b: number) => a + Math.floor(w.rand() * (b - a + 1));
  const onExpire = seed % 2 ? "charge" : "refund";
  const refill = seed % 3 === 0 ? { everyMs: 7000 } : undefined;
  const budget = rnd(20_000, 200_000);
  return w.run(async () => {
    await x.create("a", { amount: budget, onExpire, refill });
    faults = true;
    const calls: Call[] = [];
    const exported: Entry[] = [];
    let live = true;
    const upset = (async () => {
      while (live) {
        await x.sleep(rnd(200, 600));
        const up = [...w.nodes.keys()].filter((n) => !n.includes("/dir"));
        const dice = w.rand();
        if (dice < 0.6 && up.length) w.crash(up[rnd(0, up.length - 1)]!, rnd(0, 700));
        else if (dice < 0.75) await x.objects.admin("a").moveLeader(REGIONS[rnd(0, 4)]!).catch(() => {});
        else if (dice < 0.85) await x.service(rnd(0, 4)).topUp("a", { ref: `r${rnd(1, 5)}`, amount: 5000 }).catch(() => {});
        else await x.objects.get("a", { region: REGIONS[rnd(0, 4)]! }).tend({}).catch(() => {});
      }
    })();
    await Promise.all(
      Array.from({ length: 25 }, async (_, i) => {
        for (let k = 0; k < 8; k++) {
          await x.sleep(rnd(0, 1500));
          const s = () => x.service(w.rand() < 0.7 ? i : rnd(0, 4));
          const c: Call = { token: `${i}-${k}`, amount: rnd(1, 9000) };
          const r = await s().reserve({ allowance: "a", call: c.token, token: c.token, amount: c.amount, ttlMs: rnd(300, 6000) });
          if (!r.granted) continue;
          calls.push(c);
          await x.sleep(rnd(50, 3000));
          const dice = w.rand();
          if (dice < 0.1) continue; // it died
          if (dice < 0.2) {
            c.released = await s().release({ hold: r.hold });
            continue;
          }
          const used = dice < 0.3 ? c.amount + rnd(1, 2000) : rnd(0, c.amount);
          const both = await Promise.all([s().settle({ hold: r.hold, used }), ...(w.rand() < 0.3 ? [s().settle({ hold: r.hold, used })] : [])]);
          c.settled = both.find((b) => b.settled) ?? both[0]!;
          c.used = used;
        }
      }),
    );
    live = false;
    await upset;
    faults = false;
    await x.sleep(12_000);
    await x.objects.get("a", { region: "eu" }).tend({});
    const page = await x.service(0).page("a", 0, 1000);
    exported.push(...page.entries);
    const b = await x.books("a");
    const why = `seed ${seed}`;
    expect(b.problems, why).toEqual([]);
    expect(b.ok, why).toBe(true);
    expect(b.held, why).toBe(0);

    const receipts = new Map(exported.filter((e): e is Receipt => e.kind === "hold").map((e) => [e.token, e]));
    let known = 0;
    let excess = 0;
    for (const c of calls) {
      const r = receipts.get(c.token)!;
      expect(r, `${why}: a granted hold has a receipt`).toBeDefined();
      expect(r.amount).toBe(c.amount);
      if (c.settled?.settled) {
        expect([r.state, r.charge], `${why}: ${c.token}`).toEqual(["settled", c.used]);
        known += c.used!;
        excess += Math.max(0, c.used! - c.amount);
      } else if (c.released?.settled) expect([r.state, r.charge]).toEqual(["released", 0]);
      else if (c.settled === undefined && c.released === undefined) expect([r.state, r.charge]).toEqual(["expired", onExpire === "charge" ? c.amount : 0]);
    }
    // The guarantee, from what the callers know.
    const settledLate = onExpire === "refund" ? b.books.uncovered : 0;
    expect(known, why).toBeLessThanOrEqual(b.books.minted + excess + settledLate);
    expect(b.books.charged, why).toBeGreaterThanOrEqual(known);
    if (onExpire === "charge") {
      const over = [...receipts.values()].reduce((n, r) => n + Math.max(0, r.charge - r.amount), 0);
      expect(b.books.charged, why).toBeLessThanOrEqual(b.books.minted + over);
      expect(b.books.uncovered, why).toBeLessThanOrEqual(over);
    }
    for (const e of exported) if (e.kind === "grant" && e.ref.startsWith("period-")) expect(e.amount, why).toBeLessThanOrEqual(budget);
    return { calls: calls.length, crashes: w.crashes, settled: calls.filter((c) => c.settled?.settled).length, uncovered: b.books.uncovered, expired: b.books.expired };
  }, 3_000_000);
}

test("the books balance to the unit, and no money is spent twice", async () => {
  const from = Number(process.env.FROM ?? 1);
  const seeds = Number(process.env.SEEDS ?? 8);
  const sum = { calls: 0, crashes: 0, settled: 0, uncovered: 0, expired: 0 };
  for (let s = from; s < from + seeds; s++) {
    const r = await chaos(s);
    for (const k in sum) sum[k as keyof typeof sum] += r[k as keyof typeof r];
  }
  console.log(`${seeds} seeds`, sum);
  expect(sum.settled).toBeGreaterThan(seeds * 20);
  expect(sum.expired).toBeGreaterThan(0);
});
