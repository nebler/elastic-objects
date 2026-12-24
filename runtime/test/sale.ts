/** The ticket sale as the engine sees it, for tests that drive `SimWorld` and look at stored state. */
import { TicketSale as Typed, auditSale as audit } from "../examples/ticket-sale.js";
import { settled } from "../src/core/elastic.js";

export const TicketSale = Typed.core;
export const view = (state: unknown) => settled(Typed, state);
export const auditSale = (state: unknown) => audit(view(state));
/** [ticket, buyer] of every sale. */
export const sales = (state: unknown): [number, string][] => view(state).sales.value().map((x) => [x.ticketId, x.userId]);
export const joined = (state: unknown): number => view(state).queue.value();
export const released = (state: unknown): number => view(state).released.value();
