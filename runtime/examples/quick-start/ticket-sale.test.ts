import { simulate } from "@elastic-objects/runtime/test";
import { expect, test } from "vitest";
import { TicketSale } from "./ticket-sale";

test("150 buyers in 5 regions get 100 tickets", async () => {
  const w = simulate(TicketSale, { seed: 1 });
  await w.create("s", { tickets: 100 });
  const out = await Promise.all(Array.from({ length: 150 }, (_, i) => w.get("s", { region: w.regions[i % 5]! }).buy({ userId: `u${i}` })));
  const ids = out.flatMap((r) => (r.soldOut ? [] : [r.ticketId]));
  expect(new Set(ids).size).toBe(100);
  expect((await w.exact("s")).sales.value()).toHaveLength(100);
});
