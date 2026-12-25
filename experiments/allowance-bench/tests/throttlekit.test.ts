/** ThrottleKit alone, with its own TestCoordinator and none of our code: does `federate` keep to its limit under concurrency? */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedWindow } from "@tk/algorithms/fixed-window";
import { TestCoordinator } from "@tk/federation/test-coordinator";
import { TestRegionalEscrow } from "@tk/federation/test-regional-escrow";
import { federate } from "@tk/federation/window-coupled";
import { MemoryStore } from "@tk/stores/memory";
import { twoTier } from "@tk/twotier/index";

const admitted = async (concurrent: boolean) => {
  const coordinator = new TestCoordinator({ budgetPerWindow: 100, windowMs: 1e12 });
  const limiter = federate({ strategy: fixedWindow({ limit: 100, windowMs: 1e12 }), coordinator, region: "a", batch: 10, clock: { now: () => 1000 } });
  let ok = 0;
  if (concurrent) ok = (await Promise.all(Array.from({ length: 1000 }, () => limiter.check("k")))).filter((d) => d.allowed).length;
  else for (let i = 0; i < 1000; i++) if ((await limiter.check("k")).allowed) ok++;
  return ok;
};

test("one after another: exactly the limit", async () => assert.equal(await admitted(false), 100));
test("at the same time: more than the limit, because every waiter credits the shared lease", async () => {
  const n = await admitted(true);
  console.log(`limit 100, admitted ${n} of 1000 concurrent`);
  assert.ok(n > 100);
});

const clock = { now: () => 100 };
const one = fixedWindow({ limit: 1, windowMs: 1000 });

test("ten concurrent requests for a budget of one: federate admits all, twoTier admits one", async () => {
  const f = federate({ strategy: one, coordinator: new TestCoordinator({ budgetPerWindow: 1 }), region: "a", batch: 1, clock });
  const t = twoTier({ strategy: one, l2: new MemoryStore({ clock, sweepIntervalMs: 0 }), mode: "leased", lease: { batch: 1, windowCoupled: true }, clock });
  const count = async (l: typeof f) => (await Promise.all(Array.from({ length: 10 }, () => l.check("k")))).filter((d) => d.allowed).length;
  assert.equal(await count(f), 10);
  assert.equal(await count(t), 1);
});

test("a regional refill that is stored but whose answer is lost can be spent twice", async () => {
  const run = async (stored: boolean) => {
    const coordinator = new TestCoordinator({ budgetPerWindow: 1 });
    const regionalEscrow = new TestRegionalEscrow({ clock, windowMs: 1000 });
    const refill = regionalEscrow.refill.bind(regionalEscrow);
    const process = () => federate({ strategy: one, coordinator, regionalEscrow, region: "a", batch: 1, clock });
    regionalEscrow.refill = async (...a) => {
      if (stored) await refill(...a);
      throw new Error("lost");
    };
    const first = (await process().check("k")).allowed;
    regionalEscrow.refill = refill;
    return [first, (await process().check("k")).allowed];
  };
  assert.deepEqual(await run(false), [true, false], "lost before it was stored: one unit, one admission");
  assert.deepEqual(await run(true), [true, true], "lost after it was stored: one unit, two admissions");
});
