/** The bug that gateways have, and the same traffic on the allowance. */
import { expect, test } from "vitest";
import { SimWorld } from "../../../runtime/src/core/sim.js";
import { typedClient } from "../../../runtime/src/core/typed.js";
import { Naive } from "./baselines.js";
import { REGIONS, STEADY, world } from "./world.js";

const DOLLAR = 1_000_000;

/** `n` callers in five regions; each call takes 1 to 3 s and costs `used`. */
export async function naive(n: number, amount: number, used: number, budget: number, seed: number, how: "check" | "checkEstimate") {
  const w = new SimWorld(Naive.core, { seed, config: STEADY });
  return w.run(async () => {
    const objects = typedClient(Naive, w.client);
    await objects.create("b", { amount: budget });
    let made = 0;
    await Promise.all(
      Array.from({ length: n }, async (_, i) => {
        await w.clock.sleep(w.rand() * 500);
        const o = objects.get("b", { region: REGIONS[i % 5]! });
        if (!(how === "check" ? await o.check() : await o.checkEstimate({ amount }))) return;
        made++;
        await w.clock.sleep(1000 + w.rand() * 2000);
        await o.record({ used });
      }),
    );
    return { made, spent: made * used };
  });
}

export async function allowance(n: number, amount: number, used: number, budget: number, seed: number) {
  const x = world({ seed });
  return x.w.run(async () => {
    await x.create("b", { amount: budget });
    let made = 0;
    await Promise.all(
      Array.from({ length: n }, async (_, i) => {
        await x.sleep(x.w.rand() * 500);
        const r = await x.service(i).reserve({ allowance: "b", call: `c${i}`, amount });
        if (!r.granted) return;
        made++;
        await x.sleep(1000 + x.w.rand() * 2000);
        expect((await x.service(i).settle({ hold: r.hold, used })).settled).toBe(true);
      }),
    );
    const books = await x.books("b");
    expect(books).toMatchObject({ ok: true, problems: [], held: 0 });
    expect(books.books.charged).toBe(made * used);
    return { made, spent: made * used, books };
  });
}

test("two calls of $0.75 against $1.00: check-then-record spends $1.50, the allowance $0.75", async () => {
  for (const how of ["check", "checkEstimate"] as const) expect((await naive(2, 750_000, 750_000, DOLLAR, 1, how)).spent).toBe(1.5 * DOLLAR);
  expect((await allowance(2, 750_000, 750_000, DOLLAR, 1)).spent).toBe(0.75 * DOLLAR);
});

test("200 callers in five regions, $1.00, $0.02 each", async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const [a, b, c] = [await naive(200, 20_000, 20_000, DOLLAR, seed, "check"), await naive(200, 20_000, 20_000, DOLLAR, seed, "checkEstimate"), await allowance(200, 20_000, 20_000, DOLLAR, seed)];
    expect(a.spent).toBeGreaterThan(3 * DOLLAR);
    expect(b.spent).toBeGreaterThan(3 * DOLLAR);
    expect(c.spent).toBeLessThanOrEqual(DOLLAR);
    expect(c.spent).toBeGreaterThan(0.9 * DOLLAR);
  }
});

test("estimates that are too low: over by exactly what the calls cost beyond their holds, and not for long", async () => {
  // Every call costs 1.5 times what it reserved.
  const r = await allowance(200, 20_000, 30_000, DOLLAR, 7);
  const excess = r.made * 10_000;
  expect(r.spent - DOLLAR).toBeGreaterThan(0);
  expect(r.spent - DOLLAR).toBeLessThanOrEqual(excess);
  expect(r.spent - DOLLAR).toBeLessThanOrEqual(r.books.books.debt);
});
