/**
 * Platform probes in the deterministic simulator. Nothing in runtime/ is modified.
 * Run from the repo root: experiments/limits/node_modules/.bin/tsx reviews/platform-probes/sim-probes.mts [name]
 */
import { SimWorld, type SimOptions } from "../../runtime/src/core/sim.js";
import { ElasticClient } from "../../runtime/src/core/client.js";
import { defineElastic, lattice, type ElasticDef } from "../../runtime/src/core/define.js";
import { names } from "../../runtime/src/core/node.js";
import { TicketSale } from "../../runtime/examples/ticket-sale.js";

const probes: Record<string, () => Promise<unknown>> = {};
const leaderOf = async (w: SimWorld) => (await w.client.topology(true))!.leader.name;
const disks = (w: SimWorld) => (w as any).disks as Map<string, Map<string, any>>;
const router = (w: SimWorld, over: any = {}) =>
  new ElasticClient({ def: over.def ?? w.def, net: over.net ?? w.net, clock: w.clock, rand: w.rand, latency: w.latency, config: { ...w.config, ...over.config } });
/** open-loop load; returns counters */
async function load(w: SimWorld, region: string, op: string, perSec: number, ms: number, args: any = { userId: "u" }, c = w.client) {
  let ok = 0, bad = 0; const ps: Promise<any>[] = []; const errs: Record<string, number> = {};
  for (let i = 0; i < (perSec * ms) / 1000; i++) {
    ps.push(c.call(region, op, args).then((o) => { if (o.ok) ok++; else { bad++; const k = `${o.reason}: ${o.detail ?? ""}`.slice(0, 110); errs[k] = (errs[k] ?? 0) + 1; } }, (e) => { bad++; errs[String(e).slice(0, 110)] = (errs[String(e).slice(0, 110)] ?? 0) + 1; }));
    await w.clock.sleep(1000 / perSec);
  }
  await Promise.race([Promise.all(ps), w.clock.sleep(20_000)]);
  return { ok, bad, unanswered: ps.length - ok - bad, errs };
}
const total = (a: any) => a.pool + Object.values(a.shares as Record<string, number>).reduce((x, y) => x + y, 0);

// ---- identity and creation ---------------------------------------------------
probes.identity = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    const before = await w.client.call("eu", "stock", {});
    // two isolates both see "not initialised" and lazily create the object
    const a = router(w), b = router(w);
    await a.reset({ tickets: 100 });
    let sold = 0;
    for (let i = 0; i < 10; i++) if ((await a.call("us-east", "buy", { userId: "a" })).ok) sold++;
    await b.reset({ tickets: 100 }); // the loser of the race
    await w.clock.sleep(500);
    const st: any = (await w.client.audit())!;
    // changing config.home in a deploy
    const moved = router(w, { config: { home: "eu" } });
    const after = await moved.call("eu", "stock", {});
    return { firstCallWithoutReset: before, soldBeforeSecondCreate: sold, salesAfterSecondCreate: Object.keys(st.state.sales).length, afterChangingHomeConfig: after };
  });
};

// ---- version skew --------------------------------------------------------------
interface V { likes: Record<string, number>; shares?: Record<string, number> }
const v1 = defineElastic<V>({
  name: "Post", state: () => ({ likes: {} }), init: () => ({ likes: {} }),
  join: (a, b) => (lattice.maxMap(a.likes, b.likes), a),
  read: { likes: (s) => lattice.sum(s.likes) },
  merge: { like: (s, _a, c) => ({ likes: { [c.replica]: (s.likes[c.replica] ?? 0) + 1 } }) },
});
const v2 = defineElastic<V>({
  name: "Post", state: () => ({ likes: {}, shares: {} }), init: () => ({ likes: {}, shares: {} }),
  join: (a, b) => (lattice.maxMap(a.likes, b.likes), lattice.maxMap(a.shares!, b.shares!), a),
  read: { likes: (s) => lattice.sum(s.likes), shares: (s) => lattice.sum(s.shares!) },
  merge: {
    like: (s, _a, c) => ({ likes: { [c.replica]: (s.likes[c.replica] ?? 0) + 1 }, shares: {} }),
    share: (s, _a, c) => ({ likes: {}, shares: { [c.replica]: (s.shares![c.replica] ?? 0) + 1 } }),
  },
});
/** the same, with the author writing a defensive join */
const v2safe = defineElastic<V>({ ...v2, join: (a, b) => (lattice.maxMap(a.likes, b.likes), lattice.maxMap((a.shares ??= {}), b.shares ?? {}), a),
  read: { ...v2.read, shares: (s) => lattice.sum(s.shares ?? {}) },
  merge: { ...v2.merge, share: (s, _a, c) => ({ likes: {}, shares: { [c.replica]: (s.shares?.[c.replica] ?? 0) + 1 } }) } });

async function skew(next: ElasticDef) {
  const w = new SimWorld(v1, { seed: 3 });
  return w.run(async () => {
    await w.client.reset({});
    await load(w, "eu", "like", 50, 3000);
    const t = (await w.client.topology(true))!;
    const copy = t.copies.find((c) => c.region === "eu")!.name;
    (w as any).def = next; // every node built from now on runs the new code
    w.crash(copy, 0); // the rollout reaches the copy first
    await w.clock.sleep(1000);
    const c2 = router(w, { def: next });
    const mixedNew = next.classOf("share") ? await load(w, "eu", "share", 50, 2000, {}, c2) : null;
    const mixedOld = await load(w, "eu", "like", 50, 1000, {}, c2);
    await w.clock.sleep(2000);
    w.crash(t.leader.name, 0); // now the leader
    await w.clock.sleep(3000);
    const after = await load(w, "us-east", "like", 50, 1000, {}, c2);
    await w.clock.sleep(3000);
    let shares: unknown = null;
    if (next.classOf("shares")) shares = (await c2.call("us-east", "shares", {}) as any).value ?? "unreadable";
    return { duringRollout_newOp: mixedNew, duringRollout_oldOp: mixedOld, afterLeaderUpgraded: after, ackedShares: mixedNew?.ok, sharesVisibleAtLeader: shares };
  });
}
probes.skewNaive = () => skew(v2);
probes.skewDefensive = () => skew(v2safe);

/**
 * New copy, old leader, then the old leader checkpoints before it is upgraded.
 * v1.join() ignores the unknown field, so the checkpoint has no trace of it.
 */
probes.skewCheckpoint = async () => {
  const w = new SimWorld(v1, { seed: 3 });
  return w.run(async () => {
    await w.client.reset({});
    await load(w, "eu", "like", 50, 3000);
    const t = (await w.client.topology(true))!;
    (w as any).def = v2safe;
    w.crash(t.copies.find((c) => c.region === "eu")!.name, 0);
    await w.clock.sleep(1000);
    const c2 = router(w, { def: v2safe });
    const acked = (await load(w, "eu", "share", 50, 2000, {}, c2)).ok;
    Object.assign(w.config, { spawnOpsPerSec: 1e12 }); // keep the writes on the leader
    await load(w, "us-east", "like", 300, 10_000, {}, c2); // enough commits for the old leader to checkpoint
    await w.clock.sleep(12_000); // eu goes quiet, its copy retires
    const checkpoints = (w.node(t.leader.name) as any).journal.stats.checkpoints;
    w.crash(t.leader.name, 0); // now the leader is upgraded
    await w.clock.sleep(3000);
    return { leaderCheckpoints: checkpoints, ackedShares: acked, sharesAfterRolloutCompletes: (await c2.call("us-east", "shares", {}) as any).value, copies: (await c2.topology(true))!.copies.length };
  });
};
/** New router, old leader: an op the leader does not know yet. */
probes.skewUnknownOp = async () => {
  const w = new SimWorld(v1, {});
  return w.run(async () => {
    await w.client.reset({});
    let topo = 0;
    const net = { call: (f: any, t: string, m: string, a: any) => { if (m === "topology") topo++; return w.net.call(f, t, m, a); } } as any;
    const r = await load(w, "us-east", "share", 100, 2000, {}, router(w, { def: v2safe, net }));
    return { ...r, forcedDirectoryCalls: topo };
  });
};

// ---- malformed input / tenant code -------------------------------------------
probes.throwingEscrow = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 200 });
    const r = await load(w, "us-east", "buy", 50, 6000, null); // JSON body `null`: apply() throws on destructuring
    await w.clock.sleep(3000);
    const honest = await w.client.call("us-east", "buy", { userId: "honest" });
    const a: any = await w.client.audit();
    return { malformedCalls: r, sales: Object.keys(a.state.sales).length, minted: a.minted, poolPlusShares: total(a), honestBuyer: honest };
  });
};
probes.poisonState = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 200 });
    const good = load(w, "us-east", "buy", 100, 1000);
    const bad = load(w, "us-east", "buy", 10, 1000, { userId: new Float32Array(1) }); // survives RPC, not the journal codec
    return { good: await good, bad: await bad, nodeRestarts: w.crashes };
  });
};

// ---- internal messages carry no authority ------------------------------------
probes.oneRetire = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 200 });
    const l = await leaderOf(w);
    await w.net.call("eu", l, "retire"); // one unauthenticated message
    await w.clock.sleep(60_000);
    const r = await load(w, "us-east", "buy", 20, 1000);
    w.crash(l, 0);
    await w.clock.sleep(60_000);
    return { afterOneMinute: r, afterRestart: await load(w, "us-east", "buy", 20, 1000) };
  });
};
probes.forgedBorrow = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 100_000 });
    await load(w, "eu", "buy", 50, 2000);
    const t = (await w.client.topology(true))!;
    let stolen = 0;
    for (let i = 1; i < 20; i++) {
      const r: any = await w.net.call("eu", t.leader.name, "borrow", { id: "x", seq: 1000 + i, from: t.copies[0]!.name, region: "eu", want: 1e9 });
      stolen += r.ranges.reduce((s: number, [a, b]: any) => s + b - a, 0);
    }
    return { minted: 100_000, tokensTakenBy19ForgedMessages: stolen };
  });
};

// ---- is the directory a fence inside an epoch? ---------------------------------
probes.directoryFence = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 100 });
    const old = (await w.client.topology(true))!;
    await w.client.moveLeader("eu");
    const now = (await w.client.topology(true))!;
    // What a stale same-epoch leader would send if it ever ran again (e.g. automatic failover without the old one's consent)
    const r = await w.net.call("us-east", "TicketSale/dir/us-east", "setTopology", { ...old, version: now.version + 1 });
    const t = (await w.client.topology(true))!;
    return { realLeader: now.leader.name, staleLeader: old.leader.name, accepted: r, routersNowSentTo: t.leader.name };
  });
};

// ---- directory as a dependency ---------------------------------------------------
probes.directoryDown = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 100_000 });
    await load(w, "eu", "stock", 50, 2000);
    w.crash("TicketSale/dir/us-east");
    const warm = await load(w, "eu", "stock", 50, 2000);
    const cold = await load(w, "eu", "stock", 50, 2000, {}, router(w)); // a Worker isolate that starts now
    return { warmIsolate: warm, newIsolate: cold };
  });
};
probes.directoryLoad = async () => {
  const rows: any[] = [];
  for (const [isolates, rps] of [[200, 1], [200, 10], [500, 10], [1000, 1]] as const) {
    const w = new SimWorld(TicketSale, { config: { cpuMs: { read: 0, merge: 0, exclusive: 0, escrow: 0, gossip: 0 } } });
    let topo = 0;
    const net = { call: (f: any, t: string, m: string, a: any) => { if (m === "topology") topo++; return w.net.call(f, t, m, a); } } as any;
    rows.push(await w.run(async () => {
      await w.client.reset({ tickets: 1 });
      const cs = Array.from({ length: isolates }, () => router(w, { net }));
      const ops = isolates * rps * 5;
      await Promise.all(cs.map(async (c) => { await w.clock.sleep(w.rand() * 1000 / rps); for (let i = 0; i < rps * 5; i++) { void c.call("us-east", "stock", {}); await w.clock.sleep(1000 / rps); } }));
      return { isolates, opsPerSecPerIsolate: rps, clientOpsPerSec: ops / 5, directoryReqPerSec: Math.round(topo / 5), directoryCallsPerOp: +(topo / ops).toFixed(2) };
    }));
  }
  return rows;
};
probes.unknownObject = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    for (let i = 0; i < 100; i++) await router(w, { def: { ...TicketSale, name: `bogus-${i}` } }).call("eu", "stock", {});
    return { nodesCreatedByLookingUp100ObjectsThatDoNotExist: w.nodes.size };
  });
};

// ---- one hung region vs the whole control plane ------------------------------------
probes.hungSpawn = async () => {
  const run = async (hang: boolean) => {
    const w = new SimWorld(TicketSale, { seed: 5 });
    const inner = w.net.call;
    (w.net as any).call = (f: any, t: string, m: string, a: any) => (hang && t.includes("/copy/asia/") ? new Promise(() => {}) : inner.call(w.net, f, t, m, a));
    return w.run(async () => {
      await w.client.reset({ tickets: 100_000 });
      await load(w, "asia", "stock", 30, 2000); // triggers a spawn in asia, whose init never answers
      const eu = load(w, "eu", "stock", 30, 30_000);
      await w.clock.sleep(20_000);
      const l: any = await w.net.call("us-east", await leaderOf(w), "stats");
      let moved = false; void w.client.moveLeader("eu").then(() => (moved = true));
      await eu;
      return { copiesAfter20s: l.copies, operatorMoveLeaderFinished: moved };
    });
  };
  return { healthy: await run(false), asiaHangs: await run(true) };
};

// ---- what is left behind --------------------------------------------------------------
probes.tombstones = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 1_000_000 });
    const regions = ["eu", "us-east"];
    for (let i = 0; i < 20; i++) { await load(w, regions[i % 2]!, "buy", 200, 1000); await w.client.moveLeader(regions[i % 2]!); }
    await w.clock.sleep(15_000);
    const t = (await w.client.topology(true))!;
    const live = new Set([t.leader.name, "TicketSale/dir/us-east", ...t.copies.map((c) => c.name)]);
    let deadNodes = 0, deadChars = 0, liveChars = 0;
    for (const [n, kv] of disks(w)) { let c = 0; for (const v of kv.values()) c += v?.data?.length ?? 0; if (live.has(n)) liveChars += c; else { deadNodes++; deadChars += c; } }
    return { liveNodes: live.size, deadNodesStillHoldingStorage: deadNodes, liveKB: Math.round(liveChars / 1024), deadKB: Math.round(deadChars / 1024) };
  });
};

// ---- kill switch -------------------------------------------------------------------------
probes.killSwitch = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 1_000_000 });
    await Promise.all(["us-east", "eu", "asia"].map((r) => load(w, r, "buy", 100, 3000)));
    const n0 = (await w.client.topology(true))!.copies.length;
    Object.assign(w.config, { spawnOpsPerSec: 1e12, leaderMinOpsPerSec: 1e12 }); // as if redeployed with this config
    const during = await Promise.all(["us-east", "eu", "asia"].map((r) => load(w, r, "buy", 100, 10_000)));
    const t = (await w.client.topology(true))!;
    const a: any = await w.client.audit();
    return { copiesBefore: n0, copiesAfter10s: t.copies.length, during, conserved: total(a) + Object.keys(a.state.sales).length === a.minted };
  });
};

// ---- idle ------------------------------------------------------------------------------------
probes.idle = async () => {
  const w = new SimWorld(TicketSale, {});
  return w.run(async () => {
    await w.client.reset({ tickets: 10 });
    const l: any = w.node(await leaderOf(w)); let ticks = 0; const t0 = l.tick.bind(l); l.tick = () => (ticks++, t0());
    const m0 = w.messages, r0 = w.storage.rows;
    await w.clock.sleep(60_000);
    return { ticksPerIdleMinute: ticks, messages: w.messages - m0, rows: w.storage.rows - r0, simNodes: w.nodes.size };
  }, 600_000);
};
probes.warmCost = async () => {
  const out: any[] = [];
  for (const perRegion of [0.2, 6, 20, 200]) {
    const w = new SimWorld(TicketSale, { seed: 2 });
    out.push(await w.run(async () => {
      await w.client.reset({ tickets: 10_000_000 });
      const R = ["us-east", "us-west", "eu", "asia", "sa"];
      const go = (ms: number) => Promise.all(R.flatMap((r) => [load(w, r, "stock", perRegion * 0.7, ms), load(w, r, "buy", perRegion * 0.3, ms)]));
      await go(10_000);
      const m0 = w.messages, r0 = w.storage.rows, t0 = w.clock.now();
      const res = await go(20_000); const s = 20;
      const ops = res.reduce((a, x) => a + x.ok, 0);
      const copies = (await w.client.topology(true))!.copies.length;
      return { opsPerSec: ops / s, copies, rpcPerSec: +((w.messages - m0) / s).toFixed(1), rpcPerOp: +((w.messages - m0) / ops).toFixed(2), rowsPerSec: +((w.storage.rows - r0) / s).toFixed(1), rowsPerOp: +((w.storage.rows - r0) / ops).toFixed(2) };
    }));
  }
  return out;
};

/** The router's stats window is trimmed only by summary() or at 200,000 samples. */
probes.routerMemory = async () => {
  const w = new SimWorld(TicketSale, {});
  const mb = () => (globalThis.gc?.(), process.memoryUsage().heapUsed / 1e6);
  const cs = Array.from({ length: 10 }, () => router(w)); const a = mb();
  for (const c of cs) for (let i = 0; i < 199_000; i++) c.window.record(i / 10, "read", i % 7 + 0.5, true);
  const b = mb();
  return { routers: cs.length, samplesEach: 199_000, heapMBPerRouter: +((b - a) / cs.length).toFixed(1), usedAfterwards: cs[0]!.window.summary(0).p50Ms };
};

const only = process.argv[2];
for (const [name, f] of Object.entries(probes)) {
  if (only && only !== name) continue;
  try { console.log(`\n## ${name}\n${JSON.stringify(await f(), null, 1)}`); } catch (e) { console.log(`\n## ${name}\nTHREW ${(e as Error).stack?.slice(0, 600)}`); }
}
