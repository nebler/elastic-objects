import { ElasticError } from "@elastic-objects/runtime";
import { elasticClient, elasticObject } from "@elastic-objects/runtime/cloudflare";
import { TicketSale } from "./ticket-sale";

interface Env { TICKETS: DurableObjectNamespace }
export const TicketSaleDO = elasticObject(TicketSale, "TICKETS"); // "TICKETS" is the binding's name
const connect = (env: Env) => elasticClient(TicketSale, env.TICKETS);
let sales: ReturnType<typeof connect> | undefined; // one per isolate

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    sales ??= connect(env);
    const { pathname, searchParams } = new URL(req.url);
    try {
      if (pathname === "/create") return Response.json(await sales.create("show-7", { tickets: 100 })); // again: changes nothing
      const sale = sales.get("show-7", { region: searchParams.get("region") ?? "eu" }); // nothing is sent
      const r = await sale.buy({ userId: "ann" }, { key: req.headers.get("idempotency-key") ?? undefined });
      return Response.json(r.soldOut ? { reason: "sold_out" } : { ticketId: r.ticketId });
    } catch (e) {
      if (e instanceof ElasticError) return Response.json({ code: e.code, ran: e.ran }, { status: e.retryable ? 503 : 500 });
      throw e;
    }
  },
};
