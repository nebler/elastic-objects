import { expect, it } from "vitest";
import { TicketSale } from "../../runtime/examples/ticket-sale.js";
import { explore } from "../../runtime/src/testing.js";
import { SwarmBoard } from "../agent-swarm/swarm-board.js";
import { swarmBoard, ticketSale } from "./generators.js";

it("no two calls of the ticket sale go wrong when they run apart", async () => {
  for (let seed = 1; seed <= 3; seed++) {
    const r = await explore(TicketSale, { ...ticketSale, seed });
    expect(r.report).toBe("");
    expect(r.notes).toEqual([]);
    expect(r.needKey.sort()).toEqual(["addTickets", "buy", "join"]);
  }
});

it("nor of the swarm board; only `looksNew` is a guess, and reports may be repeated", async () => {
  for (let seed = 1; seed <= 3; seed++) {
    const r = await explore(SwarmBoard, { ...swarmBoard, seed });
    expect(r.report).toBe("");
    expect(new Set(r.notes.flatMap((n) => n.methods))).toEqual(new Set(["finding"]));
    for (const m of ["report", "finding"]) expect(r.needKey).not.toContain(m);
    expect(r.needKey).toContain("reserve");
  }
});
