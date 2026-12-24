/**
 * Probes of review round 1 (reviews/round1.md) that measure instead of assert.
 * Simulator only, except `views`, which measures real CPU time on this machine.
 * Run from the repo root: examples/node_modules/.bin/tsx reviews/round1/probes.ts [name]
 */
import { Copy } from "../../runtime/src/core/copy.js";
import { defineElastic, lattice } from "../../runtime/src/core/define.js";
import { Leader } from "../../runtime/src/core/leader.js";
import { SimWorld } from "../../runtime/src/core/sim.js";
import { TicketSale } from "../../runtime/examples/ticket-sale.js";

const PIN = { scaleDownUtil: -1, scaleUpUtil: 99, retireAfterMs: 1e12, spawnOpsPerSec: 1e9, leaderMinOpsPerSec: 1e9 };
const leader = (w: SimWorld) => [...w.nodes.values()].find((x) => x instanceof Leader && (x as any).active && !(x as any).movedTo) as Leader;
const probes: Record<string, () => Promise<unknown>> = {};

/** How long does a copy go on acknowledging ops after `destroy()` has returned? The router's topology is old. */
probes.useAfterDestroy = async () => {
  const run = (lossy: boolean) => {
    let lose = false;
    const w = new SimWorld(TicketSale, { seed: 3, config: PIN, fault: (m) => (lose && m.to.includes("/copy/") && m.method === "retire" ? "request" : null) });
    return w.run(async () => {
      await w.client.create({ tickets: 1000 });
      await leader(w).spawnCopy("asia");
      const stale = w.router();
      await stale.call("asia", "stock", {});
      await w.clock.sleep(500);
      lose = lossy;
      await w.client.destroy();
      const t0 = w.clock.now();
      let acked = 0, last = 0, refused: any = null;
      while (w.clock.now() - t0 < 5000 && !refused) {
        const o = await stale.call("asia", "join", {});
        if (o.ok) acked++, (last = w.clock.now() - t0);
        else refused = o;
        await w.clock.sleep(5);
      }
      return { ackedAfterDestroy: acked, lastAckMsAfterDestroy: Math.round(last), then: refused?.code };
    });
  };
  return { retireArrives: await run(false), retireLost: await run(true) };
};

/** An idempotency key belongs to one life of an object. */
probes.keyAcrossRecreate = async () => {
  const w = new SimWorld(TicketSale, { config: PIN });
  return w.run(async () => {
    await w.client.create({ tickets: 10 });
    const a = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" });
    await w.client.destroy();
    await w.client.create({ tickets: 10 });
    const b = await w.client.call("us-east", "buy", { userId: "ann" }, { key: "k" });
    return { first: a, afterRecreate: b };
  });
};

/** Real CPU per op as the state grows, and as unsent deltas pile up on a copy (each merge joins the pile again). */
probes.views = async () => {
  type S = { m: Record<string, number>; n: Record<string, number> };
  const Big = defineElastic<S>({
    name: "Big",
    state: () => ({ m: {}, n: {} }),
    join: (a, b) => (lattice.maxMap(a.m, b.m), lattice.maxMap(a.n, b.n), a),
    read: { sum: (s) => lattice.sum(s.m), one: (s) => s.m["k1"] },
    merge: { put: (_s, a) => ({ m: { [a.k]: 1 }, n: {} }) },
  });
  const rows = [];
  for (const size of [1000, 100_000]) {
    const w = new SimWorld(Big, { config: PIN });
    rows.push(await w.run(async () => {
      await w.client.create({});
      const l = leader(w) as any;
      for (let i = 0; i < size; i++) l.state.m[`k${i}`] = 1;
      const time = (n: number, f: () => void) => { const t = performance.now(); for (let i = 0; i < n; i++) f(); return +(((performance.now() - t) / n) * 1000).toFixed(1); };
      const req = (op: string, args: any = {}) => ({ op, args, origin: "eu" });
      time(100, () => l.serveRead(req("one"))); // warm up
      return {
        entries: size,
        readOneUs: time(1000, () => l.serveRead(req("one"))),
        readSumUs: time(20, () => l.serveRead(req("sum"))),
        sumWithoutViewUs: time(20, () => Big.read!.sum!(l.state, {}, {} as any)),
        mergeUs: time(1000, () => l.serveMerge(req("put", { k: "x" }))),
      };
    }));
  }
  const piles = [];
  for (const pile of [0, 1000, 10_000]) {
    const w = new SimWorld(Big, { config: PIN });
    piles.push(await w.run(async () => {
      await w.client.create({});
      const c = w.nodes.get(await leader(w).spawnCopy("eu")) as any as Copy & Record<string, any>;
      let i = 0;
      for (; i < pile; i++) c.pending = Object.assign(c.pending ?? { m: {}, n: {} }, { m: Object.assign(c.pending?.m ?? {}, { [`p${i}`]: 1 }) });
      const t = performance.now();
      for (let k = 0; k < 50; k++) c.serveMerge({ op: "put", args: { k: `x${k}` }, origin: "eu" });
      return { unsentEntries: pile, mergeUs: +(((performance.now() - t) / 50) * 1000).toFixed(1) };
    }));
  }
  return { rows, piles };
};

const only = process.argv[2];
for (const [name, f] of Object.entries(probes)) if (!only || only === name) console.log(`\n## ${name}\n${JSON.stringify(await f(), null, 1)}`);
