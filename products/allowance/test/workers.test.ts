/** The HTTP API in local workerd: real Durable Objects, RPC and storage. Latency between regions is injected at 10%. */
import { SELF, abortAllDurableObjects, env } from "cloudflare:test";
import { expect, test } from "vitest";
import { elasticClient } from "../../../runtime/src/cloudflare.js";
import { Allowance } from "../src/allowance.js";
import { AllowanceHttpClient, guarded } from "../src/client.js";
import { reconcile } from "../src/reconcile.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const at = (i: number, token = "test-token") => new AllowanceHttpClient({ url: "http://allowance", token, region: REGIONS[i % 5], fetch: ((u: string, o: RequestInit) => SELF.fetch(u, o)) as typeof fetch });
const books = async (id: string) => reconcile((await elasticClient(Allowance, (env as any).ALLOWANCE, { latency: { scale: 0.1 } }).admin(id).audit())!);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A model that costs `used` and keeps its own bill. */
const provider = () => {
  const bill = { calls: 0, cost: 0 };
  return { bill, call: async (used: number, ms: number) => (await sleep(ms), bill.calls++, (bill.cost += used), { value: "ok", used }) };
};

test("100 callers in five regions against money for 40 calls", async () => {
  await at(0).create("a", { amount: 40_000 });
  const p = provider();
  const out = await Promise.all(Array.from({ length: 100 }, (_, i) => guarded(at(i), { allowance: "a", call: `c${i}`, amount: 1000 }, () => p.call(1000, 200))));
  for (const r of out) if (r.ok) expect(await r.settled).toMatchObject({ settled: true, uncovered: 0 });
  expect(p.bill.cost).toBeLessThanOrEqual(40_000);
  expect(p.bill.calls).toBeGreaterThanOrEqual(36);
  expect(await books("a")).toMatchObject({ ok: true, problems: [], held: 0, books: { charged: p.bill.cost } });
});

test("objects are restarted again and again while callers spend", async () => {
  await at(0).create("b", { amount: 300_000 });
  const p = provider();
  let on = true;
  const upset = (async () => {
    while (on) {
      await sleep(400);
      await abortAllDurableObjects();
    }
  })();
  let unknown = 0;
  await Promise.all(
    Array.from({ length: 15 }, async (_, i) => {
      for (let k = 0; k < 8; k++) {
        const r = await guarded(at(i), { allowance: "b", call: `${i}-${k}`, amount: 1000 + 10 * i, ttlMs: 5000 }, () => p.call(100 * (k + 1), 50));
        if (!r.ok) unknown++;
        else expect((await r.settled).settled).toBe(true);
      }
    }),
  );
  on = false;
  await upset;
  await sleep(6000);
  await elasticClient(Allowance, (env as any).ALLOWANCE, { latency: { scale: 0.1 } }).get("b", { region: "eu" }).tend({});
  const b = await books("b");
  expect(b.problems).toEqual([]);
  expect(b).toMatchObject({ ok: true, held: 0 });
  // Every call that was made is in the books. What is there beyond it are holds whose answer was lost.
  expect(b.books.charged).toBeGreaterThanOrEqual(p.bill.cost);
  expect(b.books.charged - p.bill.cost).toBeLessThanOrEqual(unknown * 1140);
  expect(p.bill.calls).toBeGreaterThan(60);
});

test("the API refuses strangers and nonsense", async () => {
  await expect(at(0, "wrong").balance("a")).rejects.toThrow("401");
  await expect(at(0).reserve({ allowance: "a", call: "c", amount: -1 })).rejects.toThrow("400");
  await expect(at(0).settle({ hold: "x", used: 1 })).rejects.toThrow("400");
  expect(await at(0).balance("nobody")).toBeNull();
  await at(0).create("c", { amount: 10 });
  expect(await at(1).topUp("c", { ref: "inv-1", amount: 5 })).toEqual({ added: true });
  expect(await at(2).balance("c")).toMatchObject({ minted: expect.any(Number), debt: 0 });
  expect(await at(2).reserve({ allowance: "c", call: "x", amount: 16 })).toMatchObject({ granted: false, reason: "exhausted", allowance: "c" });
});
