/** npm run classify: look for calls of the example objects that go wrong when two copies run them apart, and print a table. */
import { TicketSale } from "../../runtime/examples/ticket-sale.js";
import type { Elastic } from "../../runtime/src/index.js";
import { type ExploreOptions, explore } from "../../runtime/src/testing.js";
import { SwarmBoard } from "../agent-swarm/swarm-board.js";
import { swarmBoard, ticketSale } from "./generators.js";

async function check(def: Elastic, options: ExploreOptions<any, any, any>) {
  const r = await explore(def, options);
  console.log(`\n${def.name}: ${r.ok ? "no counterexample" : `FAILS\n${r.report}`}`);
  const partners = (found: typeof r.notes, m: string) => [...new Set(found.filter((f) => f.methods.includes(m)).map((f) => f.methods.find((x) => x !== m) ?? m))].join(", ");
  console.table(
    Object.keys(def.methods).map((m) => ({
      method: m,
      class: def.methods[m].class,
      "loses or breaks something next to": partners(r.failures, m),
      "answers from old data next to": partners(r.notes, m),
      "a retry": def.methods[m].class === "read" ? "is harmless" : r.needKey.includes(m) ? "needs a key" : "leaves the same state",
    })),
  );
  if (!r.ok) process.exitCode = 1;
}
await check(TicketSale, ticketSale);
await check(SwarmBoard, swarmBoard);
