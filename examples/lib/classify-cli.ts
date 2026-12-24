/** npm run classify: check both example objects and print a table. */
import { TicketSale } from "../../runtime/examples/ticket-sale.js";
import { SwarmBoard } from "../agent-swarm/swarm-board.js";
import { classify } from "./classify.js";
import { swarmArgs, swarmParams, ticketArgs, ticketParams } from "./generators.js";

let bad = 0;
for (const [def, params, gen] of [[TicketSale, ticketParams, ticketArgs], [SwarmBoard, swarmParams, swarmArgs]] as const) {
  const r = classify(def, params, gen);
  console.log(`\n${def.name}: join ${r.join.ok ? "passes all laws" : `FAILS ${r.join.failures.map((f) => f.law).join(", ")}`}`);
  console.table(r.ops.map((o) => ({ op: o.op, declared: o.declared, suggested: o.suggested, retrySafe: o.retrySafe, why: o.why })));
  if (!r.join.ok) bad++;
  // Declaring something weaker than the evidence supports is a bug; stronger is only slow.
  for (const o of r.ops) if (o.mutatesState || (o.declared === "merge" && o.suggested === "coordinate") || (o.declared === "read" && o.suggested !== "read")) bad++;
}
process.exitCode = bad ? 1 : 0;
