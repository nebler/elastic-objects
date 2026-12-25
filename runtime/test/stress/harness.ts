/**
 * One random run of the object in object.ts, against everything that can go
 * wrong, and every check that we know. A seed picks its own mix: which faults,
 * how often, how small the internal tables are, which methods. (Runs in which
 * everything happens at once hide what needs one thing to happen a lot.)
 *
 * What is checked:
 *  - while it runs: answers to repeats, reads and exact methods against the
 *    model (a consistent cut, no older than they say), the books by `audit()`,
 *    one live leader, leases, deadlines, nobody answers after `destroy`;
 *  - after each life, once it is calm: the state against the sequential model,
 *    every acknowledged call, the order of exclusive calls against real time,
 *    the copies against the leader, keys that must still be known, that every
 *    kind of call works again, and that exactly what is left can be sold.
 */
import type { CallOptions, ElasticClient } from "../../src/core/client.js";
import { seeded } from "../../src/core/clock.js";
import { limits as disk } from "../../src/core/journal.js";
import { Leader, limits } from "../../src/core/leader.js";
import { type Outcome, keepKeysMs, names, withConfig } from "../../src/core/node.js";
import { SimWorld } from "../../src/core/sim.js";
import { type Call, check } from "./model.js";
import { type Args, type Family, type Look, TAKES, handFamily, lastRun, restartRuns, typedFamily } from "./object.js";

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const INTERNAL = new Set(["stop", "gossip", "borrow", "release", "seek", "report", "retire", "init", "prepare", "activate", "setTopology", "create"]);
const ONCE = new Set(["init", "create", "destroy", "prepare", "activate", "stop", "retire"]);
/** Where a crash hurts: how likely a node dies around such a message, if the seed has that. */
const PIVOTS: Record<string, number> = { activate: 0.3, prepare: 0.15, init: 0.05, retire: 0.1, setTopology: 0.03, report: 0.04, release: 0.04, seek: 0.03, borrow: 0.03, gossip: 0.015, op: 0.004 };

export const NOTHING = { acked: 0, lives: 0, soldOut: 0, unknown: 0, replayed: 0, full: 0, refusedKeys: 0, silent: 0, compacted: 0, idle: 0, looks: 0, exact: 0, audits: 0, moves: 0, crashes: 0, spawned: 0, soldTheRest: 0, careful: 0, youngKeys: 0, laws: 0, ambushes: 0, versions: 0, diskFaults: 0 };
export type Stats = typeof NOTHING;

/** The mix of one seed. */
function plan(seed: number) {
  const r = seeded(seed * 7919 + 13);
  const one = <T>(...xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const some = (p: number, x: number) => (r() < p ? x : 0);
  const family: Family = seed % 8 === 0 ? handFamily : typedFamily;
  const ops = family.ops.filter(() => r() < 0.7);
  if (ops.length < 3) ops.push("buy", "note", "count");
  /** With few rows every other write is a checkpoint of the whole state: keep that short. */
  const ring = one(16, 60, 512);
  return {
    family,
    ops,
    lives: ring === 16 ? 1 : one(1, 1, 2, 3),
    users: one(4, 8, 14),
    think: one(20, 60, 150),
    scale: one(0.3, 1, 2),
    gossipMs: one(20, 50, 100),
    minChunk: one(1, 2, 5),
    leaseMs: one(0, 0, 2000, 3000),
    retireAfterMs: one(1500, 1500, 15_000),
    commitMs: one(0, 0, 4),
    /** How long a write to the disk takes: what is said meanwhile may be lost in a crash. */
    storageMs: one(2, 2, 12),
    readMs: one(0, 0, 5),
    /** Seconds under load per life. */
    load: 1500 + r() * (ring === 16 ? 1500 : 4500),
    lost: one(0, 0.01, 0.03, 0.08),
    late: some(0.6, 0.01),
    twice: some(0.6, 0.03),
    slow: some(0.6, 0.03),
    slowReports: some(0.5, 0.4),
    crashEvery: one(0, 300, 800),
    downMs: one(200, 1000, 7000),
    pivots: r() < 0.5,
    disk: some(0.35, 0.004),
    /** Work of the virtual CPU per merge: calls wait, and things change meanwhile. */
    cpuMs: one(1, 1, 12),
    /** A caller's first attempt gets no answer, and its copy is cut off at the same moment. */
    ambush: some(0.6, 0.2),
    moveEvery: one(0, 0, 400, 1500),
    compactEvery: one(0, 50, 50, 400),
    churnEvery: one(0, 150, 600),
    cutEvery: one(0, 0, 1500),
    auditEvery: one(0, 700),
    deploys: one<number[]>([0], [0, 1, 2], [0, 1, 2], [0, 2], [1, 2], [2]),
    rollback: r() < 0.5,
    keyed: one(0.2, 0.6, 1),
    /** Few keys, or keys that are used again once they must be forgotten. */
    keys: one("many", "many", "few", "again"),
    stock: one(5, 60, 60, 600),
    logEntries: one(8, 60, 4000),
    ring,
    checkpointChars: one(0, 4000, 65536),
    partChars: one(2000, 500_000),
    skew: r() < 0.7,
  };
}

/** The same text for the same data, in whatever order its keys were made. */
const canonical = (x: unknown): string => (typeof x !== "object" || x === null ? JSON.stringify(x) : Array.isArray(x) ? `[${x.map(canonical)}]` : `{${Object.keys(x).sort().map((k) => JSON.stringify(k) + canonical((x as any)[k]))}}`);

interface Acked { id: string; op: string; args: Args; value: any; key?: string; began: number; ended: number; first: boolean }

export async function stress(seed: number): Promise<Stats & { digest: string }> {
  const was = [{ ...limits }, { ...disk }] as const;
  restartRuns();
  const p = plan(seed);
  Object.assign(limits, { log: p.logEntries, compactShare: 1e9 });
  Object.assign(disk, { ring: p.ring, checkpointChars: p.checkpointChars, partChars: p.partChars });
  try {
    return await go(seed, p);
  } finally {
    Object.assign(limits, was[0]);
    Object.assign(disk, was[1]);
  }
}

async function go(seed: number, p: ReturnType<typeof plan>): Promise<Stats & { digest: string }> {
  const { family, lives } = p;
  const { versions } = family;
  const stats = { ...NOTHING };
  const opTimeoutMs = p.keys === "many" ? 10_000 : 4000;
  const keepMs = keepKeysMs(withConfig({ opTimeoutMs }));
  let deployed = p.deploys[0]!;
  let calm = false;
  /** How much gossip is lost while a careful buyer looks for the last units. */
  let deaf = 0;
  let over = false;
  const problems: string[] = [];
  const problem = (what: string) => void problems.push(what);
  const verify = (where: string) => {
    if (problems.length) throw new Error(`seed ${seed}, ${where}, t=${Math.round(w.clock.now())}: ${[...new Set(problems)].sort((a, b) => Number(/times:/.test(b)) - Number(/times:/.test(a))).slice(0, process.env.TRACE ? 40 : 4).join(" | ")}`);
  };
  const rate = (x: number) => !calm && x > 0 && w.rand() < x;
  const skewOf = (n: string) => (p.skew ? ((n.length * 7919 + seed) % 5) * 1000 : 0);

  const w: SimWorld = new SimWorld(versions[deployed]!, {
    seed,
    latency: { scale: p.scale },
    config: {
      gossipMs: p.gossipMs,
      retireAfterMs: p.retireAfterMs,
      leaderCooldownMs: 1500,
      spawnOpsPerSec: 5,
      sleepAfterMs: 500,
      commitMs: p.commitMs,
      cpuMs: { merge: p.cpuMs, read: p.cpuMs },
      escrow: { minChunk: p.minChunk, leaseMs: p.leaseMs },
      opTimeoutMs,
      rpcTimeoutMs: Math.min(3000, opTimeoutMs / 2),
      ...(p.keys === "few" && { keys: { max: 40 } }),
      ...(p.keys === "again" && { keys: { ttlMs: keepMs } }),
    },
    storageMs: p.storageMs,
    readMs: p.readMs,
    clockErrorMs: skewOf,
    fault: () => (rate(p.lost) ? (w.rand() < 0.5 ? "request" : "reply") : null),
    // Reads fail in a row: a node may have to try its recovery several times.
    storageFault: ({ op }) => rate(op === "read" ? 10 * p.disk : p.disk) && !!++stats.diskFaults,
  });

  const restart = w.restart.bind(w);
  w.restart = (n: string) => (restarted.set(n, w.clock.now()), restart(n));

  // ---- the network -------------------------------------------------------------
  const inner = w.net.call.bind(w.net) as any;
  /** Nodes that nobody hears, and that hear nobody, until then. */
  const cut = new Map<string, number>();
  const open = new Set<string>();
  /** Copies that get slow answers to their gossip, until then. */
  const late = new Map<string, number>();
  const cutOff = (n: string, ms: number) => {
    cut.set(n, w.clock.now() + ms);
    if (w.rand() < 0.5) open.add(n);
    else open.delete(n);
  };
  /** When the call that a router is making now began, by id. */
  const active = new Map<string, number>();
  const isCut = (n: string | null) => n !== null && (cut.get(n) ?? 0) > w.clock.now();
  /** When each copy sent its last gossip that was answered. */
  const contact = new Map<string, number>();
  (w.net as any).call = (from: string, to: string, method: string, args: any) => {
    const { sender } = w;
    const sent = w.clock.now();
    const gone = () => w.clock.sleep(w.rand() * 200).then(() => Promise.reject(new Error("sim: gave up")));
    // Some nodes that are cut off from the others can still be reached by their users.
    if (isCut(sender) || (isCut(to) && !(sender === null && open.has(to)))) return gone();
    const since = method === "op" && sender === null && args.key !== undefined ? active.get(args.args?.id) : undefined;
    if (since !== undefined && sent - since > opTimeoutMs + 1) problem(`the router repeats ${args.args.id} after ${Math.round(sent - since)} ms`);
    const later = (ms: number) => {
      const msg = structuredClone(args);
      void w.clock.sleep(w.rand() * ms).then(() => inner(from, to, method, msg)).catch(() => {});
    };
    if (method === "gossip" && w.rand() < deaf) return w.rand() < 0.5 ? gone() : inner(from, to, method, args).then(gone);
    // Late: the caller has given up, but the message is still on its way.
    if (method !== "reset" && rate(p.late)) return (method === "op" && doubled.add(args.args?.id)), later(p.keys === "many" ? 5000 : 700), gone(); // a key is not kept for longer
    // Delivered twice, the second time perhaps much later: every message, except a write without a key (nothing could tell
    // the second one from a new call) and `reset` (which says "erase what is there").
    const once = method === "reset" || method === "sequence" || (method === "op" && args.key === undefined && !args.read);
    // (Those that happen once in a life more often, or they would never be repeated.)
    if (!once && rate(ONCE.has(method) ? 0.25 * Math.sign(p.twice) : p.twice)) (method === "op" && doubled.add(args.args?.id)), later(method === "op" && p.keys !== "many" ? 700 : ONCE.has(method) ? 8000 : 3000);
    if (p.pivots && rate(PIVOTS[method] ?? 0)) {
      // Who dies, and when: before the message leaves, on its way, or when it has been handled.
      const who = sender && w.rand() < 0.5 ? sender : to;
      void w.clock.sleep(w.rand() ** 3 * 300).then(() => w.nodes.has(who) && w.crash(who, w.rand() * w.rand() * p.downMs));
    }
    let answer: Promise<any> = inner(from, to, method, args);
    answer = answer.then((r) => (isCut(sender) || (isCut(to) && !(sender === null && open.has(to))) ? Promise.reject(new Error("sim: cut off")) : r));
    // A slow answer: what it says may be out of date when it arrives.
    if ((INTERNAL.has(method) || method === "topology") && rate(method === "report" ? p.slowReports : p.slow)) answer = answer.then((r) => w.clock.sleep(w.rand() * 2500).then(() => r));
    if (method === "gossip" && sender !== null && (late.get(sender) ?? 0) > sent) answer = answer.then((r) => w.clock.sleep(600).then(() => r));
    if (method === "op") {
      answer = answer.then((r) => {
        if (r.ok && !r.replayed && r.value && !r.value.soldOut && sender === null) executed.set(args.args?.id, [...(executed.get(args.args?.id) ?? []), { epoch: names.parse(r.served).epoch, at: r.value.at ? r.value.at - skewOf(r.served) : w.clock.now() }]);
        if (r.ok && !r.replayed && r.value?.at) ranAt.push({ node: r.served, at: r.value.at - skewOf(r.served) });
        return rate(p.lost) ? gone() : r;
      });
    }
    if (method === "gossip") void answer.then((r) => typeof r?.ver === "number" && contact.set(sender!, Math.max(contact.get(sender!) ?? 0, sent)), () => {});
    return answer;
  };

  // ---- what we know ------------------------------------------------------------
  const calls = new Map<string, Call>();
  const acked = new Map<number, Acked[]>(); // by epoch
  const notRun: string[] = [];
  /** Calls that ran and said so, also if the answer got lost: more than the callers know. */
  const executed = new Map<string, { epoch: number; at: number }[]>();
  /** Calls of which another message is on its way: "did not run" can only be about the one that was answered. */
  const doubled = new Set<string>();
  /** Calls whose caller got no clear answer before: that attempt may still run while the next one is under way. */
  const unclear = new Set<string>();
  const presentEpoch = () => (w.nodes.get("Stress/dir/us-east") as any)?.topo?.epoch as number | undefined;
  const ranAt: { node: string; at: number }[] = [];
  /** Runs that somebody has seen, by epoch: they must not be undone. */
  const witnessed = new Map<number, Set<number>>();
  /** When each leader was last restarted. */
  const restarted = new Map<string, number>();
  /** Calls that were told "did not run", and the number of the last run at that moment. */
  const denied: { id: string; run: number; why: string }[] = [];
  let ids = 0;
  let stop = false;
  /** Epochs that are over: when `destroy` returned, and the nodes that it could not reach. */
  const sealed = new Map<number, { at: number; silent: string[]; known: string[] }>();
  /** Silent nodes may go on; so may a copy that a silent leader started unseen. */
  const mayAnswer = (node: string, sent: number) => {
    const s = sealed.get(names.parse(node).epoch);
    // A leader that comes back asks the directory before it serves. So being silent excuses it only until then.
    if (s?.silent.includes(node) && node.includes("/leader/") && sent > s.at && (restarted.get(node) ?? 0) > s.at && sent > restarted.get(node)!) problem(`${node} came back after destroy and serves`);
    if (!s || sent <= s.at || s.silent.includes(node) || (!s.known.includes(node) && s.silent.some((n) => n.includes("/leader/")))) return;
    problem(`${node} answered after destroy (silent: ${s.silent})`);
  };
  const missing = (seen: Look, epoch: number, before: number, who: string) => {
    for (const a of acked.get(epoch) ?? []) if (a.ended < before && !(a.id in seen.runs)) return problem(`${who} missed ${a.op} ${a.id}, acknowledged at ${Math.round(a.ended)}, before ${Math.round(before)}`);
    if (seen.notes) for (const a of acked.get(epoch) ?? []) if (a.ended < before && a.value?.noted && !seen.notes.includes(a.id)) return problem(`${who} missed the text of ${a.id}`);
  };

  const routers: ElasticClient[] = versions.map((def) => w.router({ def }));
  const old: ElasticClient[] = versions.map((def) => w.router({ def }));
  /** Mostly routers that have been around for a while; during a deploy of any version so far. */
  const router = () => {
    const v = p.deploys[Math.floor(w.rand() * (p.deploys.indexOf(deployed) + 1))]!;
    return w.rand() < 0.05 ? w.router({ def: versions[v]! }) : routers[v]!;
  };
  const near = () => REGIONS[Math.floor(w.rand() * w.rand() * 5)]!;

  /** Send one attempt and check everything that its answer says by itself. */
  const send = async (c: ElasticClient, op: string, args: Args, o: CallOptions): Promise<Outcome & { sent: number }> => {
    const sent = w.clock.now();
    const v = versions.indexOf((c as any).deps.def);
    const before = op === "exact" ? sent : 0;
    if (o.key !== undefined) active.set(args.id, sent);
    const out = await c.call(near(), op, args, o);
    active.delete(args.id);
    const t = w.clock.now();
    if (process.env.TRACE === args.id) console.log(t, "CALL", op, args, JSON.stringify(out));
    if (t - sent > (o.timeoutMs ?? opTimeoutMs) + 10) problem(`${op} ${args.id} took ${Math.round(t - sent)} ms of ${o.timeoutMs}`);
    if (!out.ok) {
      if (out.retryable && out.ran !== "no" && o.key === undefined && versions[v]!.classOf(op) !== "read") problem(`${op} ${args.id} is retryable, but may have run and has no key`);
      if (out.ran === "no" && out.code !== "bad_argument") {
        // Whoever says so must know it, also of earlier attempts with this key, unless the object is gone.
        const gone = out.code === "not_found" || /being created/.test(out.detail ?? "");
        const present = presentEpoch();
        if (executed.get(args.id)?.some((x) => x.epoch === present) && !gone) problem(`${op} ${args.id} ran, and is said not to have run: ${out.code} ${out.detail}`);
        if (gone && !doubled.has(args.id) && executed.get(args.id)?.some((x) => x.at >= sent)) problem(`${op} ${args.id} ran just now, and is said not to have run: ${out.detail}`);
        if (!doubled.has(args.id) && !gone) denied.push({ id: args.id, run: lastRun(), why: `${out.code} ${out.detail}` });
      }
      if (out.code === "threw" && !/bad order|no units|no cents/.test(out.detail ?? "")) problem(`${op} ${args.id} threw: ${out.detail}`);
      if (out.code === "unknown_op" && !(p.deploys.length > 1)) problem(`${op}: ${out.detail}`);
      return { ...out, sent };
    }
    const value = out.value as any;
    const { epoch } = names.parse(out.served);
    mayAnswer(out.served, sent);
    if (o.key !== undefined && !doubled.has(args.id) && !unclear.has(args.id) && executed.get(args.id)?.some((x) => x.at >= sent && x.epoch !== epoch)) problem(`one call of ${op} ${args.id} ran in two lives of the object`);
    if (value?.sly) problem(`${args.id} went on without units`);
    if (value?.scratch !== undefined && value.scratch !== 1) problem(`${args.id} saw the arguments of another run`);
    if (value?.at !== undefined && !out.replayed) {
      const at = value.at - skewOf(out.served);
      if (!(at >= sent && at <= t)) problem(`${args.id} ran at ${at}, and was called from ${sent} to ${t}`);
      if (p.leaseMs && out.served.includes("/copy/") && value.tokens && !(at - (contact.get(out.served) ?? 0) < p.leaseMs)) problem(`${out.served} sold ${at - (contact.get(out.served) ?? 0)} ms after its last contact`);
    }
    if (op === "exact" && !out.replayed) {
      stats.exact++;
      const seen: Look = value.seen ?? value.result;
      check(seen, calls, p.stock, (x) => problem(`${args.id} (exact) saw: ${x}`));
      missing(seen, epoch, before, `${args.id} (exact)`);
    }
    return { ...out, sent };
  };
  const see = (epoch: number, run: number) => {
    if (!witnessed.has(epoch)) witnessed.set(epoch, new Set());
    if (run) witnessed.get(epoch)!.add(run);
  };
  const glance = async () => {
    const sent = w.clock.now();
    const o = await router().call(near(), "size", null, { timeoutMs: 3000 });
    if (!o.ok) return;
    if (typeof o.stalenessMs !== "number" || typeof o.sinceSyncMs !== "number") problem(`a read at ${o.served} does not say how old it is`);
    const { epoch } = names.parse(o.served);
    see(epoch, o.value as number);
    for (const a of (acked.get(epoch) ?? []).slice(-300)) {
      if (a.ended < sent - o.stalenessMs! && a.value?.run > (o.value as number)) problem(`a read at ${o.served}, ${Math.round(o.stalenessMs!)} ms old, knows of nothing after run ${o.value}, and run ${a.value.run} was acknowledged ${Math.round(sent - a.ended)} ms before`);
    }
  };
  const looks = async () => {
    const sent = w.clock.now();
    const out = await router().call(REGIONS[Math.floor(w.rand() * 5)]!, "look", null, { timeoutMs: 3000 });
    if (!out.ok) return;
    const { epoch } = names.parse(out.served);
    mayAnswer(out.served, sent);
    stats.looks++;
    for (const m of Object.values((out.value as Look).runs).flat()) see(epoch, parseInt(m));
    check(out.value as Look, calls, p.stock, (x) => problem(`a read at ${out.served} saw: ${x}`));
    missing(out.value as Look, epoch, sent - out.stalenessMs!, `a read at ${out.served}, ${Math.round(out.stalenessMs!)} ms old,`);
  };

  // ---- callers -----------------------------------------------------------------
  const make = (op: string): Args => {
    const args: Args = { id: `i${ids++}`, qty: 1 + Math.floor(w.rand() ** 4 * 6), amount: Math.floor(w.rand() * 60) - 20, slot: `s${Math.floor(w.rand() ** 2 * 5)}` };
    if (TAKES.has(op) && op !== "swap" && w.rand() < 0.04) args.bad = true;
    if (TAKES.has(op) && op !== "swap" && w.rand() < 0.1) args.sly = true;
    calls.set(args.id, { op, args: { ...args } });
    return args;
  };
  const accept = (o: Outcome & { sent: number }, a: Omit<Acked, "value" | "ended" | "first">) => {
    if (!o.ok) return;
    const { epoch } = names.parse(o.served);
    stats.acked++;
    if (!acked.has(epoch)) acked.set(epoch, []);
    if ((o.value as any)?.soldOut) return void stats.soldOut++;
    acked.get(epoch)!.push({ ...a, value: o.value, ended: w.clock.now(), first: !o.replayed });
  };
  /** A repeat that reaches a copy: no router does this, but the promise is "whichever copy or leader they reach". */
  const elsewhere = async (op: string, args: Args, key: string): Promise<Outcome & { sent: number }> => {
    const sent = w.clock.now();
    const t = await router().topology().catch(() => null);
    const copy = t?.copies[Math.floor(w.rand() * t.copies.length)];
    if (!copy) return send(router(), op, { ...args }, { key, timeoutMs: 3000 });
    const out = await Promise.race([w.net.call<Outcome>(copy.region, copy.name, "op", { op, args: { ...args }, origin: copy.region, key }), w.clock.sleep(3000).then(() => Promise.reject(new Error("late")))]).catch((e): Outcome => ({ ok: false, reason: "error", code: "unreachable", ran: "unknown", retryable: true, detail: String(e) }));
    if (out.ok) mayAnswer(out.served, sent);
    else if (!(out as any).sure && out.ran === "no") return { ...out, ran: "unknown", sent }; // it is about this message only
    return { ...out, sent };
  };
  /**
   * One message that arrives several times, and nobody asks again. Meanwhile the copy is in no state to run it: it has
   * just restarted and hears nothing from the leader, or it is retiring.
   */
  const echo = async (op: string, args: Args, key: string): Promise<boolean> => {
    const t = await router().topology().catch(() => null);
    const copy = t?.copies[Math.floor(w.rand() * t.copies.length)]?.name;
    if (!copy || !w.nodes.has(copy)) return false;
    stats.ambushes++;
    doubled.add(args.id);
    const deliver = () => void w.net.call(names.regionOf(copy), copy, "op", { op, args: { ...args }, origin: names.regionOf(copy), key, first: true }).catch(() => {});
    const restart = w.rand() < 0.5;
    late.set(copy, w.clock.now() + 600);
    if (restart) w.crash(copy, 0);
    deliver();
    await w.clock.sleep(w.rand() * 20);
    if (!restart) for (const l of leaders() as any[]) l.retireCopy(copy);
    for (let k = 0; k < 3; k++) {
      await w.clock.sleep(w.rand() * 500);
      deliver();
    }
    return true;
  };
  /** One logical call, with whatever repeats its caller makes. */
  const logical = async (op: string, key: string | undefined, timeouts = true) => {
    const args = make(op);
    const { id } = args;
    const began = w.clock.now();
    let first = w.rand() < 0.6;
    let answer: { epoch: number; text: string } | undefined;
    let ran = false;
    for (let tries = key ? 6 : 1, again = w.rand() < 0.3; tries > 0; tries--) {
      if (key !== undefined && first && rate(p.ambush / 2) && (await echo(op, args, key))) return;
      const hasty = key !== undefined && first && rate(p.ambush);
      if (hasty) {
        // This attempt is given up at once, wherever it is, and perhaps the node that has it is cut off just then.
        const t = await router().topology().catch(() => null);
        const copy = t?.copies[Math.floor(w.rand() * t.copies.length)];
        if (copy) {
          doubled.add(id);
          const message = { op, args: { ...args }, origin: copy.region, key, first: true };
          const deliver = () => void w.net.call(copy.region, copy.name, "op", structuredClone(message)).catch(() => {});
          const fate = w.rand();
          if (fate < 0.8) deliver();
          else {
            // It is still on its way when the repeat below asks the copy about it, and when the copy restarts.
            void w.clock.sleep(300 + w.rand() * 300).then(() => w.nodes.has(copy.name) && w.crash(copy.name, 0));
            void w.clock.sleep(700 + w.rand() * 700).then(deliver);
          }
          await w.clock.sleep(w.rand() * 30);
          if (fate < 0.35) cutOff(copy.name, w.rand() * 5000);
          else if (fate < 0.5 && w.nodes.has(copy.name)) w.crash(copy.name, w.rand() * 300);
          else if (fate < 0.65) for (const l of leaders() as any[]) l.retireCopy(copy.name);
          if (w.rand() < 0.5) void w.clock.sleep(w.rand() * 1400).then(deliver);
          stats.ambushes++;
          ran = true;
          first = false;
        }
      }
      const o = key !== undefined && !first && w.rand() < 0.1 ? await elsewhere(op, args, key) : await send(router(), op, { ...args }, { key, first, timeoutMs: timeouts && w.rand() < 0.1 ? 100 : 3000 });
      first = false;
      if (o.ok) {
        ran = true;
        const { epoch } = names.parse(o.served);
        const text = JSON.stringify(o.value);
        // A key means something within one life of the object only.
        if (answer?.epoch === epoch && answer.text !== text) problem(`the answer to ${op} ${id} changed from ${answer.text.slice(0, 80)} to ${text.slice(0, 80)}`);
        if (!answer) accept(o, { id, op, args, key, began });
        answer ??= { epoch, text };
        if (o.replayed) stats.replayed++;
        if (!again) break;
        again = false;
      } else {
        if (o.ran === "unknown") (ran = true), unclear.add(id), stats.unknown++;
        if (o.code === "overloaded" && o.detail?.includes("idempotency key")) stats.full++;
        if (!key || !o.retryable) break;
      }
      // A caller may repeat only as long as the key is kept.
      if (w.clock.now() - began > keepMs - 3500 - opTimeoutMs / 4) break;
      await w.clock.sleep(w.rand() * 300);
    }
    if (!ran) notRun.push(id);
    if (answer && key && w.rand() < 0.05 && w.clock.now() - began < keepMs / 3) {
      // The same key for another call: refused, whoever is asked.
      // (An exclusive call does not find out about a merge that no copy has reported yet, so stay in the class.)
      const alike = p.ops.filter((x) => versions.every((v) => v.classOf(x) === v.classOf(op)));
      const what = alike[Math.floor(w.rand() * alike.length)]!;
      const other = make(what);
      const o = await send(router(), what, other, { key, timeoutMs: 3000 });
      if (o.ok && names.parse(o.served).epoch === answer.epoch && !(o.value as any)?.soldOut) problem(`the key of ${id} answered ${other.id}`);
      else if (!o.ok && o.ran === "no") notRun.push(other.id), stats.refusedKeys++;
    }
  };
  /** Ask again for the answers to keyed calls that must still be known. */
  const remember = async (epoch: number, n: number) => {
    const fresh = (acked.get(epoch) ?? []).filter((a) => a.key?.startsWith("k") && w.clock.now() - a.began < keepMs - 3500);
    for (let i = 0; i < n && fresh.length; i++) {
      const a = fresh.splice(Math.floor(w.rand() * fresh.length), 1)[0]!;
      if (w.clock.now() - a.began >= keepMs - 3500) continue;
      doubled.add(a.id); // others may be asking the same
      const o = await send(router(), a.op, { ...a.args }, { key: a.key, timeoutMs: 3000 });
      if (!o.ok) {
        if (o.ran === "no" && o.code === "bad_argument" && presentEpoch() === epoch) problem(`the key of ${a.op} ${a.id} is refused: ${o.detail}`);
        continue;
      }
      if (names.parse(o.served).epoch !== epoch) continue;
      stats.replayed++;
      if (JSON.stringify(o.value) !== JSON.stringify(a.value)) problem(`the answer to ${a.op} ${a.id} is now ${JSON.stringify(o.value).slice(0, 100)}`);
    }
  };
  const user = async (me: number) => {
    let used = -Infinity;
    const own = `mine${me} ${ids}`;
    while (!stop && !problems.length) {
      if (w.rand() < 0.04) await looks();
      if (w.rand() < 0.15) await glance();
      const op = p.ops[Math.floor(w.rand() ** 1.2 * p.ops.length)]!;
      let key: string | undefined;
      // The answer of `exact` is the whole state, and is kept with its key.
      if (w.rand() < (op === "exact" ? p.keyed / 10 : p.keyed)) {
        if (p.keys !== "again" || me > 5) key = `k${ids}`;
        // Used again once every node must have forgotten it.
        else if (w.clock.now() - used > keepMs + 3 * opTimeoutMs) key = own;
      }
      await logical(op, key);
      if (key?.startsWith("mine")) used = w.clock.now();
      if (w.rand() < 0.03) await remember(Math.max(...acked.keys()), 2);
      await w.clock.sleep(w.rand() * p.think);
    }
  };

  // ---- trouble -----------------------------------------------------------------
  const leaders = () => [...w.nodes.values()].filter((n): n is Leader => n instanceof Leader && live(n));
  const live = (n: any) => n.booted && n.active && !n.movedTo && !n.retired && !n.gate;
  const every = async (ms: number, f: () => unknown) => {
    if (!ms) return;
    while (!over) {
      await w.clock.sleep(ms * (0.3 + 1.4 * w.rand()));
      if (calm) await w.clock.sleep(200);
      else await f();
    }
  };
  const anyNode = (f: (name: string) => void) => {
    const all = [...w.nodes.keys()];
    if (all.length) f(all[Math.floor(w.rand() * all.length)]!);
  };
  const trouble = [
    every(p.crashEvery, () => anyNode((n) => w.crash(n, w.rand() < 0.5 ? 0 : w.rand() * p.downMs))),
    every(p.moveEvery, () => void routers[deployed]!.moveLeader(REGIONS[Math.floor(w.rand() * 5)]!).then(() => stats.moves++, () => {})),
    every(p.cutEvery, () => anyNode((n) => cutOff(n, 300 + w.rand() * 5000))),
    // The leader may compact at any moment, with the lock that its own control loop takes.
    every(p.compactEvery, async () => {
      for (const l of leaders() as any[]) {
        stats.compacted += await Promise.race([l.locked(async () => (live(l) && !calm ? l.compact(1) : 0)), w.clock.sleep(300).then(() => 0)]);
      }
    }),
    // Copies come and go for no reason.
    every(p.churnEvery, () => {
      for (const l of leaders() as any[]) {
        const copies = [...l.copies.keys()];
        if (copies.length > 3 || (copies.length && w.rand() < 0.5)) l.retireCopy(copies[Math.floor(w.rand() * copies.length)]);
        else void (l.stayUp(), l.spawnCopy(REGIONS[Math.floor(w.rand() * 5)])).then(() => stats.spawned++, () => {});
      }
    }),
    every(p.auditEvery, async () => {
      const a = await Promise.race([routers[deployed]!.audit().catch(() => null), w.clock.sleep(4000).then(() => null)]);
      if (!a) return;
      stats.audits++;
      for (const x of a.problems) if (!/cannot read/.test(x)) problem(`audit under load: ${x}`);
    }),
    // Every key that is young enough is known to the leader or to a copy that will still tell it, however often the
    // leader moved, restarted or was full. (Not checked while a node is down or starting: it may be the one that knows.)
    every(300, () => {
      const l = leaders()[0] as any;
      if (!l) return;
      const { epoch } = names.parse(l.name);
      const nodes = [...l.copies.keys(), ...l.unlisted].map((n) => w.nodes.get(n) as any);
      if (presentEpoch() !== epoch) return; // it is over, and the leader does not know yet
      if (nodes.some((n) => !n?.booted)) return;
      const now = w.clock.now();
      for (const a of (acked.get(epoch) ?? []).slice(-400)) {
        if (!a.key || now - a.began > keepMs - 100) continue;
        const knows = (n: any) => !n.drained && n.keys.get(a.key, n.deps.clock.now())?.out;
        if (!knows(l) && !nodes.some(knows)) problem(`the key of ${a.op} ${a.id} is forgotten after ${Math.round(now - a.began)} ms`);
      }
      stats.youngKeys++;
    }),
    // The join does not mind order or repeats, keeps nothing of its arguments, and the state holds every delta in the log.
    every(1500, () => {
      for (const l of leaders() as any[]) {
        const deltas: any[] = l.log.map((e: any) => e.delta).filter((d: any) => d !== undefined).slice(-8);
        if (!deltas.length) continue;
        const join = (xs: any[]) => canonical(xs.reduce((a, b) => l.schema.join(a, b), l.deps.def.state()));
        const before = deltas.map(canonical);
        const one = join(deltas);
        const shuffled = [...deltas, ...deltas.slice(0, 3)].map((d) => [w.rand(), d]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
        if (join(shuffled) !== one) problem("the join depends on order or repeats");
        const state = canonical(l.state);
        if (canonical(l.schema.join(structuredClone(l.state), deltas[0])) !== state) problem("joining a delta again changes the state");
        if (deltas.some((d, i) => canonical(d) !== before[i])) problem("a join changed its argument");
        stats.laws++;
      }
    }),
    /** At most one live leader per epoch, whenever we look. */
    (async () => {
      while (!over) {
        await w.clock.sleep(calm ? 50 : 7);
        if (w.nodes.has("")) problem("a message to nobody");
        const at = new Map<number, string>();
        for (const l of leaders()) {
          const e = names.parse(l.name).epoch;
          if (at.has(e)) problem(`two leaders in epoch ${e}: ${at.get(e)} and ${l.name}`);
          at.set(e, l.name);
          const { removed } = (l as any).deps.def;
          if (removed?.includes("scrap") && l.pool("scrap").count) problem(`${l.name} has ${l.pool("scrap").count} units of a removed quantity`);
          if (p.keys === "few" && (l as any).keys.size > 160) problem(`the key table holds ${(l as any).keys.size}, and may hold 40`);
        }
      }
    })(),
  ];
  const codeOf = (name: string) => versions.indexOf((w.nodes.get(name) as any).deps.def);
  /** While a deploy is under way, new nodes may start on either version. */
  let rolling: number[] | null = null;
  const code = (w as any).code as Map<string, unknown>;
  const known = code.get.bind(code);
  code.get = (n: string) => {
    if (rolling && !known(n)) code.set(n, versions[rolling[Math.floor(w.rand() * 2)]!]);
    return known(n);
  };
  const deploy = async (all: boolean, from: number) => {
    // Nodes that are down come back on the new code too, in the end.
    if (all) for (const n of (w as any).disks.keys()) if (w.isDown(n)) (w as any).code.set(n, versions[deployed]);
    for (let k = 0; ; k++) {
      // One by one, but not for ever: former leaders pile up, and new nodes may start on the old version.
      if (k === 25 && !all) (all = true), (rolling = null);
      const old = [...w.nodes.keys()].filter((n) => codeOf(n) < deployed);
      if (!old.length) return;
      const name = (k === 0 && w.rand() < 0.4 && leaders().find((l) => old.includes(l.name))?.name) || old[Math.floor(w.rand() * old.length)]!;
      w.upgrade(name, versions[deployed]!, all ? 0 : w.rand() * 200);
      if (!all && p.rollback && w.rand() < 0.3) {
        await w.clock.sleep(w.rand() * 500); // rolled back for a moment
        if (w.nodes.has(name)) w.upgrade(name, versions[from]!, 0);
      }
      if (!all) await w.clock.sleep(100 + w.rand() * 300);
    }
  };
  const until = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
    let last: unknown;
    for (let k = 0; k < 600; k++) {
      try {
        return await f();
      } catch (e) {
        last = e;
        await w.clock.sleep(200);
      }
    }
    throw new Error(`seed ${seed}: ${what} never succeeded: ${last}`);
  };
  const create = () => router().create({ units: p.stock });
  const createTwice = async () => {
    const [a, b] = await Promise.all([1, 2].map(() => until("create", create)));
    if (a!.epoch !== b!.epoch) problem(`two creators made two lives: ${a!.epoch} and ${b!.epoch}`);
    return a!.epoch;
  };
  /** Somebody who still has the old route, and does not look for a new one. */
  const probe = async (nodes: string[]) => {
    for (let k = 0; k < 25 && !over; k++) {
      for (const n of nodes) {
        const sent = w.clock.now();
        const op = w.rand() < 0.5 ? "note" : "count";
        void w.net.call<Outcome>(names.regionOf(n), n, "op", { op, args: make(op), origin: names.regionOf(n) }).then((o) => o.ok && mayAnswer(o.served, sent), () => {});
      }
      await w.clock.sleep(20 + 20 * k);
    }
  };
  const destroy = async (how: "destroy" | "reset") => {
    const stale = old[deployed]!; // it keeps the route it has now
    await stale.topology(true);
    const t = await router().topology(true);
    const epoch = t?.epoch;
    // Sometimes nodes are down just now, and for longer than `destroy` waits.
    if (w.rand() < 0.4) for (const n of [...w.nodes.keys()]) if (!n.includes("/dir/") && names.parse(n).epoch === epoch && w.rand() < 0.4) w.crash(n, w.rand() * 40_000);
    if (w.rand() < 0.4) for (const c of t?.copies ?? []) if (w.rand() < 0.5) cutOff(c.name, 5000 + w.rand() * 5000);
    if (w.rand() < 0.3 && t) {
      // Copies that are unlisted at the last moment, by a leader that then goes down.
      for (const l of leaders() as any[]) {
        for (const c of [...l.copies.keys()]) if (w.rand() < 0.5) l.retireCopy(c);
        await w.clock.sleep(w.rand() * 100);
        if (w.nodes.has(l.name)) w.crash(l.name, 10_000 + w.rand() * 10_000);
      }
    }
    const reachable = [...w.nodes.keys()].filter((n) => !isCut(n));
    const crashes = w.crashes;
    let r: { destroyed: boolean; silent: string[] };
    if (how === "destroy") r = await router().destroy();
    else {
      const { silent } = await router().reset({ units: p.stock });
      r = { destroyed: true, silent };
    }
    if (r.destroyed && epoch !== undefined && !t!.destroyed) sealed.set(epoch, { at: w.clock.now(), silent: r.silent, known: t!.copies.map((c) => c.name) });
    if (r.silent.length) stats.silent++;
    // Nothing is lost in a calm network, so a node that is up must have heard of it.
    if (calm && w.crashes === crashes) for (const n of r.silent) if (n.includes("/copy/") && reachable.includes(n)) problem(`destroy calls ${n} silent, and it was there`);
    if (epoch !== undefined && t!.leader.name) void probe([t!.leader.name, ...t!.copies.map((c) => c.name)]);
    for (const region of REGIONS) {
      const sent = w.clock.now();
      const args = make("note");
      const o = await stale.call(region, "note", args, { timeoutMs: 1000 });
      if (o.ok) mayAnswer(o.served, sent), accept({ ...o, sent }, { id: args.id, op: "note", args, began: sent });
    }
  };

  // ---- after a life --------------------------------------------------------------
  const settleDown = async (epoch: number) => {
    // Copies that nobody uses retire, and those that were cut off come back, however long that takes.
    await w.clock.sleep(9000); // the last late message arrives, and a heartbeat brings its write to the copies that stay
    for (let k = 0; ; k++) {
      await w.clock.sleep(500);
      const l = leaders().find((x) => names.parse(x.name).epoch === epoch) as any;
      if (l && !l.unlisted.size && !l.orphans.size && !l.starting.size && !w.isDown(l.name)) break;
      // A leader that sleeps leaves a copy that never started alone until somebody calls.
      if (k % 4 === 0 && l) await routers[deployed]!.call(names.regionOf(l.name), "size", null);
      if (k > 400) throw new Error(`seed ${seed}: the object never settles: ${l ? `unlisted ${[...l.unlisted]}, orphans ${JSON.stringify([...l.orphans])}, starting ${[...l.starting]}, down ${w.isDown(l.name)}` : "no leader"}`);
    }
    await w.clock.sleep(2500); // the last of them may have brought writes just now
  };
  const finalLook = async (life: number, epoch: number): Promise<{ seen: Look; audit: any }> => {
    const c = routers[deployed]!;
    let patience = 25;
    const audit = (await until("audit", async () => {
      const a = (await c.audit())!;
      if (a.missing.length) throw new Error(`no answer from ${a.missing}`);
      // What is on its way arrives, or goes back, without anybody asking for it.
      if (a.inTransit && patience-- > 0) throw new Error("units are under way");
      if (a.inTransit) problem(`${a.inTransit} units are under way, and stay there`);
      return a;
    })) as any;
    for (const x of audit.problems) problem(`audit: ${x}`);
    verify(`life ${life}`);
    const seen = family.look(audit.state, deployed);
    const results = check(seen, calls, p.stock, (x) => problem(`the end: ${x}`));
    const mine = acked.get(epoch) ?? [];
    for (const a of mine) {
      if (!(a.id in seen.runs)) {
        problem(`acknowledged ${a.op} ${a.id} is gone`);
        continue;
      }
      if (a.value?.noted && seen.notes && !seen.notes.includes(a.id)) problem(`the text of ${a.id} is gone`);
      for (const t of a.value?.tokens ?? []) if (seen.sold[t]?.[0] !== a.id) problem(`serial ${t} of ${a.id} went to ${seen.sold[t]}`);
      const r = results.get(a.id);
      if (r && a.value) for (const f of ["n", "owner"] as const) if (a.value[f] !== undefined && r[f] !== a.value[f]) problem(`${a.op} ${a.id} answered ${f} ${a.value[f]}, and the model says ${r[f]}`);
    }
    for (const id of notRun) if (id in seen.runs && !doubled.has(id)) problem(`${calls.get(id)!.op} ${id} was said not to have run`);
    for (const { id, run, why } of denied) if (seen.runs[id]?.some((m) => Number(m.split(":")[0]) <= run)) problem(`${calls.get(id)!.op} ${id} had run when somebody said that it had not: ${why}`);
    const there = new Set(Object.values(seen.runs).flat().map((m) => parseInt(m)));
    for (const run of witnessed.get(epoch) ?? []) if (!there.has(run)) problem(`run ${run} was seen, and is gone`);
    for (const { node, at } of ranAt.splice(0)) {
      const s = sealed.get(names.parse(node).epoch);
      if (s && at > s.at && !s.silent.includes(node) && (s.known.includes(node) || !s.silent.some((n) => n.includes("/leader/")))) problem(`${node} ran a call ${at - s.at} ms after destroy had returned`);
    }
    // Real time: a call that ended before another one began comes first.
    const exclusive = mine.flatMap((a) => (results.has(a.id) ? [{ ...a, n: results.get(a.id)!.n }] : [])).sort((a, b) => b.n - a.n);
    let ended = Infinity;
    for (const a of exclusive) {
      if (ended < a.began) problem(`${a.op} ${a.id} is number ${a.n}, but a later one had ended before it began`);
      ended = Math.min(ended, a.ended);
    }
    const all = (o: any) => Object.values(o.shares as Record<string, number>).reduce((x, y) => x + y, o.pool);
    for (const [pool, left] of [["units", seen.units], ["cents", seen.cents]] as const) if (left !== undefined && all(audit.pools[pool]) !== left) problem(`${left} ${pool} are left, and the books hold ${all(audit.pools[pool])}`);
    for (const l of leaders()) if (names.parse(l.name).epoch !== epoch) problem(`${l.name} still leads, and epoch ${epoch} is the present one`);
    const { sold } = seen;
    const cents = mine.filter((a) => a.value?.cents).length;
    if (Object.keys(sold).length !== audit.pools.units.spent) problem(`${Object.keys(sold).length} serials sold, and ${audit.pools.units.spent} units spent`);
    if (cents) {
      // Cents carry their serials in the answers only.
      const once = new Set<number>();
      for (const a of mine) for (const t of a.value?.cents ?? []) once.has(t) ? problem(`cent ${t} was given out twice`) : once.add(t);
    }
    if (deployed === 2 && audit.pools.scrap && all(audit.pools.scrap)) problem("units of a removed quantity are still there");
    // Every copy ends up with the leader's state.
    const text = (x: Look) => JSON.stringify(Object.entries(x).map(([k, v]) => [k, typeof v === "object" ? (Array.isArray(v) ? [...v].sort() : Object.entries(v).map((e) => JSON.stringify(e)).sort()) : v]));
    for (const [name, node] of w.nodes) {
      const x = node as any;
      if (names.parse(name).role !== "copy" || names.parse(name).epoch !== epoch || !x.ready || x.retired || x.needSync) continue;
      if (text(family.look(x.state, deployed)) !== text(seen)) problem(`${name} did not converge`);
    }
    verify(`life ${life}`);
    return { seen, audit };
  };
  /** Everything works again, at the first try. */
  const works = async (life: number) => {
    for (const region of REGIONS) {
      const op = w.rand() < 0.5 ? "note" : "count";
      const began = w.clock.now();
      const args = make(op);
      const o = await routers[deployed]!.call(region, op, args, { timeoutMs: 9000 });
      if (!o.ok) problem(`all is calm, and ${op} from ${region} fails: ${o.code} ${o.detail}`);
      else accept({ ...o, sent: began }, { id: args.id, op, args, began });
    }
    const args = make("exact");
    const o = await send(routers[deployed]!, "exact", args, { timeoutMs: 9000 });
    if (!o.ok) problem(`all is calm, and an exact method fails: ${o.code} ${o.detail}`);
    await w.clock.sleep(2500); // until every copy has heard of it
    verify(`life ${life}`);
  };
  /** After "none left", new stock can be bought everywhere, soon. */
  const restock = async (life: number) => {
    const args = { ...make("mint"), qty: 40 };
    calls.set(args.id, { op: "mint", args });
    const o = await send(routers[deployed]!, "mint", args, { timeoutMs: 9000 });
    if (!o.ok) return problem(`all is calm, and mint fails: ${o.code} ${o.detail}`);
    await w.clock.sleep(1000);
    for (const region of REGIONS) {
      const args = { ...make("buy"), qty: 1, amount: 1 };
      delete args.bad;
      delete args.sly;
      calls.set(args.id, { op: "buy", args });
      const o = await routers[deployed]!.call(region, "buy", args, { timeoutMs: 9000 });
      if (o.ok && (o.value as any).soldOut) problem(`40 units were added a second ago, and ${region} still says that none are left`);
    }
    verify(`life ${life}`);
  };
  /** Copies in three more regions. */
  const spread = async () => {
    for (const r of REGIONS.slice(1, 4)) {
      await until("a leader that serves", async () => {
        const l = leaders()[0] as any;
        l.stayUp(); // as it is when its policy starts copies
        await l.spawnCopy(r);
      });
    }
  };
  /** What is left can be sold to the last unit, wherever it is, and no more. */
  const sellTheRest = async (life: number, epoch: number, left: number) => {
    await spread();
    await w.clock.sleep(3 * p.gossipMs + 500);
    let sold = 0;
    const step = Math.max(1, Math.ceil(left / 30));
    await Promise.all(
      REGIONS.map(async (region) => {
        for (let qty = step, no = 0; no < 6; ) {
          const args = { ...make("buy"), qty, amount: 1 };
          delete args.bad;
          delete args.sly;
          calls.set(args.id, { op: "buy", args });
          const o = await routers[deployed]!.call(region, "buy", args, { timeoutMs: 9000 });
          if (o.ok && (o.value as any).tokens) (sold += qty), (no = 0), accept({ ...o, sent: 0 }, { id: args.id, op: "buy", args, began: 0 });
          else if (o.ok && qty > 1) qty = 1;
          else {
            no++;
            await w.clock.sleep(150);
          }
        }
      }),
    );
    stats.soldTheRest++;
    await w.clock.sleep(2500);
    const { seen } = await finalLook(life, epoch);
    if (sold > left || seen.units) problem(`${left} units were left, ${sold} could be sold, and ${seen.units} are left`);
    verify(`life ${life}`);
  };

  /**
   * One buyer at a time, and nobody else: then nothing is on its way to a copy,
   * and "none left" must be true, however much gossip is lost.
   */
  const lookForTheLast = async (life: number, epoch: number) => {
    await spread();
    await w.clock.sleep(1500);
    deaf = 0.8;
    const books = async () => {
      const { pools } = await until("audit", async () => {
        const a = (await routers[deployed]!.audit()) as any;
        if (a.missing.length) throw new Error(`no answer from ${a.missing}`);
        return a;
      });
      return Object.values(pools.units.shares as Record<string, number>).reduce((a, b) => a + b, pools.units.pool);
    };
    for (let k = 0, left = await books(); left > 0; k++) {
      const trouble = k < 30; // then it must come to an end
      if (!trouble) deaf = 0;
      if (k > 100) return problem(`${left} units are left, and nobody can buy them`);
      const op = family === typedFamily && w.rand() < 0.5 ? "grab" : "buy"; // `grab` runs at the leader
      const args = { ...make(op), qty: 1 + Math.floor(w.rand() * Math.min(4, left)), amount: 1 };
      delete args.bad;
      delete args.sly;
      calls.set(args.id, { op, args });
      const began = w.clock.now();
      const running = () => [...w.nodes.keys()].filter((n) => n.includes(`/${epoch}/copy/`) && (w.nodes.get(n) as any).ready && !(w.nodes.get(n) as any).retired);
      if (!running().length) await spread(), await w.clock.sleep(1000); // they retire when nobody calls
      const copies = running();
      // Sometimes the copy that holds most is down just now.
      const share = (n: string) => (w.nodes.get(n) as any).share("units").count as number;
      if (trouble && w.rand() < (left > 6 ? 0.2 : 0.6) && copies.length) w.crash([...copies].sort((a, b) => share(b) - share(a))[0]!, 1000 + w.rand() * 3000);
      // One case is allowed: a grant that a copy has not got yet, or lost in a crash and has to fetch again.
      let [underWay, asking] = [false, true];
      void (async () => {
        for (; asking; await w.clock.sleep(5)) {
          for (const l of leaders() as any[]) for (const [n, g] of l.grants) if (g.seq > ((w.nodes.get(n) as any)?.borrowSeq ?? g.seq)) underWay = true;
        }
      })();
      const up = copies[Math.floor(w.rand() * copies.length)];
      const region = up && w.rand() < 0.6 ? names.regionOf(up) : REGIONS[Math.floor(w.rand() * 5)]!;
      const o = await routers[deployed]!.call(region, op, args, { timeoutMs: 9000 });
      asking = false;
      if (o.ok && (o.value as any).tokens) accept({ ...o, sent: began }, { id: args.id, op, args, began });
      else if ((o.ok || o.code === "threw") && !underWay) problem(`${left} units are left, and ${args.qty} for ${args.id} were refused: ${JSON.stringify(o)}`);
      verify(`life ${life}`);
      await w.clock.sleep(1000); // borrows ahead of time arrive
      left = await books();
    }
    deaf = 0;
    stats.careful++;
    await w.clock.sleep(2500);
    await finalLook(life, epoch);
  };

  // ---- the run -----------------------------------------------------------------------
  let digest = "";
  await w.run(async () => {
    for (let life = 0; life < lives; life++) {
      stats.lives++;
      stop = false;
      let present = await createTwice();
      calm = false;
      const users = Array.from({ length: p.users }, (_, i) => user(i));
      const from = deployed;
      const next = p.deploys[p.deploys.indexOf(deployed) + 1];
      if (next !== undefined && (life > 0 || w.rand() < 0.5 || lives === 1)) {
        await w.clock.sleep(w.rand() * 1500);
        deployed = next;
        stats.versions++;
        w.def = versions[deployed]!;
        for (const [n] of w.nodes) if (!(w as any).code.has(n)) (w as any).code.set(n, versions[from]);
        rolling = [from, deployed];
        await deploy(false, from);
        rolling = null;
      }
      await w.clock.sleep(p.load);
      verify(`life ${life}`);
      if (w.rand() < 0.35) {
        // Ended under load, and made again at once by somebody else.
        const d = until("destroy", () => destroy(w.rand() < 0.3 ? "reset" : "destroy"));
        await w.clock.sleep(w.rand() * 300);
        await Promise.all([d, until("create", create)]);
        present = await createTwice(); // the `create` before may have come before the end
        await w.clock.sleep(1500);
      }
      stop = true;
      await Promise.all(users);
      if (w.rand() < 0.4) {
        await w.clock.sleep(4000); // copies retire, the leader falls asleep
        stop = false;
        const woken = Array.from({ length: 5 }, (_, i) => user(i));
        await w.clock.sleep(700);
        stop = true;
        await Promise.all(woken);
      }
      verify(`life ${life}`);
      calm = true;
      cut.clear();
      await deploy(true, from);
      const c = routers[deployed]!;
      if ((await createTwice()) !== present) problem(`life ${present} is over, and nobody ended it`);
      const epoch = (await until("topology", async () => (await c.topology(true))!)).epoch;
      if (acked.has(epoch)) await remember(epoch, 12);
      await settleDown(epoch);
      const { seen, audit } = await finalLook(life, epoch);
      digest += JSON.stringify([seen, audit.pools, w.messages, w.crashes, w.storage.rows]);
      if (w.rand() < 0.3) {
        // Nobody calls: no node may run a timer or write.
        await w.clock.sleep(45_000); // longer than any node is down
        const before = [w.ticks, w.storage.rows];
        await w.clock.sleep(10_000);
        if (w.ticks !== before[0] || w.storage.rows !== before[1]) problem("an idle object works");
        stats.idle++;
      }
      await works(life);
      const again = await finalLook(life, epoch);
      if (w.rand() < 0.65 && !(await c.stats()).leader.lapsed) {
        const { pools } = again.audit;
        const left = Object.values(pools.units.shares as Record<string, number>).reduce((a, b) => a + b, pools.units.pool);
        if (left <= 80 && !p.leaseMs && w.rand() < 0.8) await lookForTheLast(life, epoch);
        else await sellTheRest(life, epoch, left);
        await restock(life);
      }
      if (life < lives - 1) await until("destroy", () => destroy("destroy"));
    }
    verify("the end");
    over = true;
    await Promise.all(trouble);
  }, 3_000_000);
  stats.crashes = w.crashes;
  return { ...stats, digest };
}
