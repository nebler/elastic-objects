/** One OS process = one region: a Rivet node serving pool `region-<name>`. */
import { setup } from "rivetkit";
import { TicketSale } from "@elastic-objects/runtime/examples/ticket-sale";
import { Register } from "../../../runtime/test/objects.js";
import { ACTOR, elasticActor } from "../src/rivet.js";
import { OPTS } from "./options.js";

const registry = setup({
  use: { [ACTOR]: elasticActor([TicketSale, { core: Register }], OPTS) },
  noWelcome: true,
  startServices: false,
  // Snapshots and handoff images travel as action arguments; the default is 64 KiB.
  maxIncomingMessageSize: Number(process.env.MAX_MSG ?? 16 * 1024 * 1024),
  maxOutgoingMessageSize: Number(process.env.MAX_MSG ?? 16 * 1024 * 1024),
  endpoint: process.env.ENGINE!,
  node: { poolName: `region-${process.env.REGION}` },
});
registry.start();
