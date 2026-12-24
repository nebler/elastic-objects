/** What `explore` needs to know about the two example objects. The pools of arguments are small on purpose, so that calls meet. */
import { TicketSale, auditSale } from "../../runtime/examples/ticket-sale.js";
import type { Elastic, Methods, Shape } from "../../runtime/src/index.js";
import type { ExploreOptions } from "../../runtime/src/testing.js";
import { SwarmBoard } from "../agent-swarm/swarm-board.js";

const options = <S extends Shape, P, M extends Methods>(_def: Elastic<S, P, M>, o: ExploreOptions<S, P, M>) => o;

const user = (r: () => number) => ({ userId: `u${Math.floor(r() * 3)}` });
export const ticketSale = options(TicketSale, {
  params: { tickets: 6 },
  calls: { join: user, buy: user, addTickets: (r) => ({ n: Math.floor(r() * 4) }) },
  rule: (s) => auditSale(s).ok && s.sales.value().length + s.stock.value() === s.released.value(),
});

const agent = (r: () => number) => `a${Math.floor(r() * 3)}`;
const taskId = (r: () => number) => `t${Math.floor(r() * 3)}`;
const hold = (r: () => number) => ({ agent: agent(r), taskId: taskId(r), fence: 1 + Math.floor(r() * 3), refundCents: Math.floor(r() * 5) });
export const swarmBoard = options(SwarmBoard, {
  params: { budgetCents: 40, tasks: ["t0", "t1", "t2"].map((id) => ({ id, area: "core" })) },
  calls: {
    report: (r) => ({ agent: agent(r), tokens: Math.floor(r() * 100) }),
    finding: (r) => ({ agent: agent(r), area: "core", key: `f${Math.floor(r() * 3)}` }),
    reserve: (r) => ({ cents: 1 + Math.floor(r() * 12) }),
    claim: (r) => ({ agent: agent(r), taskId: taskId(r) }),
    claimNext: (r) => ({ agent: agent(r) }),
    complete: hold,
    release: hold,
  },
  rule: (s) => [...s.tasks.entries()].filter(([, t]) => t.status === "done").length === s.done.value(),
});
