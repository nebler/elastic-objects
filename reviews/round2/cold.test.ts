import { explore, simulate } from "@elastic-objects/runtime/test";
import { expect, test } from "vitest";
import { SpendBudget } from "./spend-budget";
import { TripDoc } from "./trip-doc";

test("a budget is never overspent, holds come back, and a window refills it", async () => {
  const w = simulate(SpendBudget, { seed: 1 });
  await w.create("ann", { cents: 1000 });
  const spent = await Promise.all(Array.from({ length: 80 }, (_, i) => w.get("ann", { region: w.regions[i % 5]! }).spend({ cents: 15 })));
  expect(spent.filter((r) => r === "ok").length).toBeLessThanOrEqual(66);
  const ann = w.get("ann", { region: "eu" });
  await w.sleep(60_000);                                              // virtual time starts near 0, so the first window is window 0
  expect(await ann.refill({})).toBeGreaterThan(900);
  expect(await ann.hold({ id: "h1", cents: 100, ttlMs: 1000 })).toBe(true);
  expect(await ann.settle({ id: "h1", used: 40 })).toBe("settled");
  expect(await ann.hold({ id: "h2", cents: 100, ttlMs: 1000 })).toBe(true);
  await w.sleep(1500);
  expect(await ann.sweep({})).toBe(100);
  expect(await ann.settle({ id: "h2", used: 5 })).toBe("unknown");      // too late: it has expired
  expect((await w.exact("ann")).budget.value()).toBe(960);
});

test("a trip page converges, and only one of two renames wins", async () => {
  const w = simulate(TripDoc, { seed: 2 });
  await w.create("lisbon", { title: "Trip" });
  const [a, b] = [w.get("lisbon", { region: "eu" }), w.get("lisbon", { region: "asia" })];
  await Promise.all([a.vote({ me: "ann", place: "Alfama" }), b.vote({ me: "ann", place: "Alfama" }), a.heartbeat({ me: "ann" }), b.comment({ by: "bob", text: "hi" })]);
  const renames = await Promise.all([a.rename({ title: "Lisbon", expect: "Trip" }), b.rename({ title: "Porto", expect: "Trip" })]);
  expect(renames.filter((r) => r.ok)).toHaveLength(1);
  expect(await a.addTodo({ id: "1", text: "book", by: "ann" })).toBe(true);
  await w.sleep(1000);
  const page = await b.page({ me: "bob" });
  expect(page.comments).toHaveLength(1);
  expect(page.here).toEqual(["ann"]);
  expect((await w.exact("lisbon")).voters.at("Alfama").value().size).toBe(1);
});

test("explore", async () => {
  const r = await explore(TripDoc, { params: { title: "T" }, calls: { vote: () => ({ me: "a", place: "x" }), comment: () => ({ by: "a", text: "b" }), addTodo: () => ({ id: "1", text: "t", by: "a" }), lock: () => undefined } });
  expect(r.report).toBe("");
});
