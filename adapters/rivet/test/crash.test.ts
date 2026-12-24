/**
 * Durability on Rivet: take out the processes that host the leader and a copy
 * in the middle of a sale, start new ones, and check that every acknowledged
 * sale survived and no ticket was sold twice.
 *
 *  - SIGKILL: the processes are gone.
 *  - SIGSTOP, then SIGCONT once a replacement serves: the old leader comes back
 *    with its memory intact and believes it still leads. Only the engine's
 *    fencing of the old activation's storage can stop it.
 *
 * Needs a runtime core that uses `storage.write`.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { TicketSale, type Sale, auditSale } from "@elastic-objects/runtime/examples/ticket-sale";
import { elasticClient } from "../src/rivet.js";
import { type Cluster, startCluster } from "./cluster.js";
import { OPTS, REGIONS } from "./options.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let world: Cluster;
// Rivet's default is to wait 45 s before it declares a silent node dead. This is
// what RivetKit sets for local development.
const LOST_MS = process.env.NODE_LOST_MS ?? "7000";
beforeEach(async () => void (world = await startCluster(8810, { RIVET__PEGBOARD__NODE_LOST_THRESHOLD: LOST_MS })), 90_000);
afterEach(() => world?.stop(), 30_000);

it.each(["SIGKILL", "SIGSTOP"] as const)("recovers the leader and a copy after %s without losing or repeating a sale", async (signal) => {
  const c = elasticClient(TicketSale, world.client, OPTS);
  const TICKETS = 3000;
  await c.reset({ tickets: TICKETS });
  const acked: number[] = [];
  let ambiguous = 0;
  let running = true;
  const buyers = Array.from({ length: 10 }, async (_, i) => {
    for (let k = 0; running; k++) {
      const out = await Promise.race([
        c.call(REGIONS[i % 5]!, "buy", { userId: `b${i}-${k}` }).catch((e) => ({ ok: false as const, detail: String(e) })),
        sleep(4000).then(() => ({ ok: false as const, detail: "client gave up" })),
      ]);
      if (!out.ok) ambiguous++;
      else if ((out.value as any).ticketId !== undefined) acked.push((out.value as any).ticketId);
      await sleep(15);
    }
  });

  await sleep(2500);
  const before = acked.length;
  const t = (await c.topology(true))!;
  expect(t.copies.some((x) => x.region === "eu")).toBe(true);
  const victims = [...new Set([t.leader.region, "eu"])];
  const killedAt = Date.now();
  const old = victims.map((r) => world.procs.get(r)!);
  for (const p of old) p.kill(signal);
  await sleep(500);
  for (const r of victims) world.startRegion(r);

  // Wait until the object answers an exclusive op again, i.e. a leader is back.
  let recoveredMs = 0;
  while (!recoveredMs) {
    const out = await Promise.race([c.call("us-west", "addTickets", { n: 0 }).catch(() => null), sleep(4000).then(() => null)]);
    if (out?.ok) recoveredMs = Date.now() - killedAt;
    else if (Date.now() - killedAt > 60_000) throw new Error("the leader did not come back in 60 s");
    else await sleep(200);
  }
  if (signal === "SIGSTOP") for (const p of old) p.kill("SIGCONT");
  await sleep(5000);
  running = false;
  await Promise.all(buyers);
  await sleep(2000);

  let a = await c.audit();
  for (let i = 0; !a && i < 10; i++) (await sleep(500), (a = await c.audit()));
  const audit = auditSale(a!.state as Sale);
  const sold = new Set(Object.values((a!.state as Sale).sales).map(([n]) => n));
  const lost = acked.filter((n) => !sold.has(n));
  console.log("crash", { signal, victims, recoveredMs, ackedBefore: before, acked: acked.length, ambiguous, lost: lost.length, audit });
  expect(acked.length).toBeGreaterThan(before);
  expect(new Set(acked).size).toBe(acked.length);
  expect(lost).toEqual([]);
  expect(audit.ok).toBe(true);
}, 120_000);
