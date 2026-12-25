/** Needs ./setup.sh: a copy of the runtime with each-quantity.patch. Skipped without it. */
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { definePurse } from "../src/purse.js";

const root = new URL("../build/runtime/src/", import.meta.url);
const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];

async function world(seed: number, loss = 0) {
  const api = await import(/* @vite-ignore */ new URL("index.ts", root).href);
  const { SimWorld } = await import(/* @vite-ignore */ new URL("core/sim.ts", root).href);
  const { typedClient } = await import(/* @vite-ignore */ new URL("core/typed.ts", root).href);
  const def = definePurse(api);
  let on = loss > 0;
  const w: any = new SimWorld(def.core, { seed, config: { spawnOpsPerSec: 1 }, fault: () => (on && w.rand() < loss ? (w.rand() < 0.5 ? "request" : "reply") : null) });
  return { w, client: typedClient(def, w.client) as any, calm: () => (on = false) };
}

describe.skipIf(!existsSync(root))("each(quantity()), patched runtime", () => {
  it("siblings in five regions who all hold one pass never draw more than it has, and other passes keep theirs", async () => {
    for (let seed = 1; seed <= Number(process.env.SEEDS ?? 6); seed++) {
      const { w, client, calm } = await world(seed, 0.02);
      await w.run(async () => {
        await client.create("p", { cents: 5000 });
        const at = (region: string) => client.get("p", { region });
        for (const pass of ["a", "b"]) expect(await at("eu").open({ pass, cents: 600 }, { key: `open-${pass}` })).toBe(true);
        const drawn: Record<string, number> = { a: 0, b: 0, c: 0 };
        let n = 0;
        const worker = async (pass: string, region: string) => {
          for (let i = 0; i < 25; i++) {
            // An unknown answer counts as drawn nowhere below; the books are checked against it from above.
            const ok = await at(region).draw({ pass, cents: 12, back: 0 }, { key: `d${n++}`, first: true }).catch(() => false);
            if (ok) drawn[pass]! += 12;
            await w.clock.sleep(100 + w.rand() * 200);
          }
        };
        const crash = (async () => {
          for (let i = 0; i < 4; i++) {
            await w.clock.sleep(700);
            const names = [...w.nodes.keys()];
            w.crash(names[Math.floor(w.rand() * names.length)], w.rand() * 300);
          }
        })();
        const half = (async () => {
          await w.clock.sleep(1500);
          for (let k = 0; k < 20; k++) if ((await at("asia").split({ from: "b", to: "c", cents: 120 }, { key: "split" }).catch(() => null)) !== null) break;
        })();
        await Promise.all([...REGIONS.map((r) => worker("a", r)), worker("b", "eu"), worker("b", "sa"), crash, half]);
        await worker("c", "us-west");
        calm();
        await w.clock.sleep(15_000);
        const a = await client.admin("p").audit();
        expect(a.problems).toEqual([]);
        expect(a.consistent).toBe(true);
        expect(drawn.a).toBeLessThanOrEqual(600);
        expect(drawn.a).toBeGreaterThan(540);
        expect(drawn.b! + drawn.c!).toBeLessThanOrEqual(600);
        expect(drawn.c).toBeLessThanOrEqual(120);
        expect(a.quantities.budget.minted - a.quantities.budget.spent).toBe(5000 - 1200);
      });
    }
  });

  it("a draw is answered in the caller's region once its copy holds a share", async () => {
    const { w, client } = await world(1);
    await w.run(async () => {
      await client.create("p", { cents: 5000 });
      const at = client.get("p", { region: "asia" });
      await at.open({ pass: "a", cents: 1200 });
      const ms: number[] = [];
      for (let i = 0; i < 90; i++) {
        const t = w.clock.now();
        expect(await at.draw({ pass: "a", cents: 12, back: i ? 4 : 0 }, { key: `k${i}`, first: true })).toBe(true);
        ms.push(w.clock.now() - t);
        await w.clock.sleep(200);
      }
      const late = ms.slice(20).sort((a, b) => a - b);
      console.log(`draw from asia, ms on the virtual clock: p50 ${late[35]!.toFixed(1)}, max ${late.at(-1)!.toFixed(1)}`);
      expect(late[35]).toBeLessThan(15);
    });
  });
});
