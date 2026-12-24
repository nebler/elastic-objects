/** v1 as shipped. All of this compiles; none of it is right. */
import { TicketSale } from "../../runtime/examples/ticket-sale.js";
import type { ElasticClient } from "../../runtime/src/core/client.js";
import { type ElasticDef, defineElastic } from "../../runtime/src/core/define.js";

declare const client: ElasticClient;
export async function mistakes() {
  await client.reset({ ticket: 100 }); // wrong parameter; also erases a running sale
  await client.call("eu", "bought", { userId: "ann" }); // no such method
  await client.call("mars", "buy", { user: "ann" }); // wrong region and argument
  await client.call("eu", "addTickets", { n: -5 }); // later sells tickets twice (probe 1)
  const out = await client.call("eu", "buy", { userId: "ann" });
  if (out.ok) (out.value as { ticket: number }).ticket.toFixed(); // the field is ticketId
}

/** The method names are gone from the type, so no client can recover them. */
export const erased: ElasticDef<any, { tickets: number }> = TicketSale;

export const Habit = defineElastic<{ n: number }>({
  name: "Habit",
  state: () => ({ n: 0 }),
  join: (a, b) => ({ n: a.n + b.n }), // counts repeats twice
  merge: { like: (s) => ({ n: s.n + 1 }) }, // loses concurrent likes (probe 7)
  exclusive: { bump: (s) => ({ result: ++s.n }) }, // lost on restart (probe 4)
});
