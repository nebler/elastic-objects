/**
 * Random runs of one object with every feature, against every fault that the
 * simulator has. `SEEDS=200 FROM=1 npx vitest run --project sim test/stress`
 * runs more; a failure names its seed, and the same seed fails again.
 * See stress/harness.ts for what is checked.
 */
import { describe, expect, it } from "vitest";
import { NOTHING, type Stats, stress } from "./stress/harness.js";

describe("stress", () => {
  it("every feature at once keeps every promise", async () => {
    const from = Number(process.env.FROM ?? 1);
    const seeds = Number(process.env.SEEDS ?? 25);
    const total: Stats = { ...NOTHING };
    const failed: string[] = [];
    for (let seed = from; seed < from + seeds; seed++) {
      try {
        const s = await stress(seed);
        for (const k of Object.keys(total) as (keyof Stats)[]) total[k] += s[k];
      } catch (e) {
        failed.push(String((e as Error).message).slice(0, 700));
        if (!process.env.KEEP_GOING) throw e;
      }
    }
    if (process.env.KEEP_GOING) console.log(JSON.stringify(total), failed);
    expect(failed).toEqual([]);
    // The run must have met what it is about.
    if (seeds >= 25) for (const [k, n] of Object.entries(total)) expect(n, k).toBeGreaterThan(0);
  });

  it("the same seed gives the same run", async () => {
    const [a, b] = [await stress(3), await stress(3)];
    expect(a).toEqual(b);
  });
});
