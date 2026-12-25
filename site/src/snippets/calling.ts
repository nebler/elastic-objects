import { type Client, type Elastic, ElasticError } from "@elastic-objects/runtime";
import type { TicketSale } from "../../../runtime/examples/ticket-sale";

type ClientOf<E> = E extends Elastic<infer S, infer P, infer M> ? Client<S, P, M> : never;

export async function checkout(sales: ClientOf<typeof TicketSale>, order: { id: string; userId: string; resent: boolean }) {
  const sale = sales.get("show-7", { region: "eu" }); // nothing is sent
  try {
    // The order id is the key: however often this is sent, one order gets one ticket.
    // `first: true` promises that the key was never sent before, so the nearest copy may run it at once.
    return await sale.buy({ userId: order.userId }, { key: order.id, first: !order.resent });
  } catch (e) {
    if (e instanceof ElasticError && e.ran === "no") return "nothing happened"; // `e.retryable`: may work later
    if (e instanceof ElasticError) return "ask again with the same order id"; // it may have run
    throw e;
  }
}
