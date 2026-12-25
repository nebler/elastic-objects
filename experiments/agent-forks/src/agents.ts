/**
 * Scripted agents whose whole memory is one plain value, so that it can be
 * saved, copied and put back while the object goes on. No LLM is called.
 *
 * One running copy is a *process*. Its memory holds what the agent believes:
 * its name, its next key number, the cents in its wallet, the task it holds,
 * and the call it is waiting for. A process writes that call into its memory
 * before it sends it, as a careful framework would.
 */
import { ElasticError } from "../../../runtime/src/index.js";
import { type Hold, LEASE_MS, PassBoard } from "./pass-board.js";
import { SwarmBoard } from "../../../examples/agent-swarm/swarm-board.js";
import { Truth } from "./truth.js";
import { type Mode, REGIONS, type World, makeWorld } from "./world.js";

/** Which of the remedies are on. */
export interface Rules {
  /**
   * step     agent name + a counter in its memory: what a replaying workflow engine does
   * fresh    a new random id per call: what a model does that writes its own request ids
   * lineage  agent name + incarnation + counter. The framework must name each incarnation
   */
  keys: "step" | "fresh" | "lineage";
  /** Where the money for the next model call is: cents in the agent's memory, or a pass in the object. */
  money: "wallet" | "pass";
  /** Who holds a task: the agent's name, or one incarnation of it. */
  lease: "agent" | "pass";
  /** The framework tells a copy that it is one. */
  told: boolean;
  /** A copy that is told throws away its wallet and its task, and goes by a new name. */
  emptyHands?: boolean;
  /** Turns paid by one draw. */
  batch?: number;
}
const base = { keys: "lineage", money: "wallet", lease: "agent", told: true } as const satisfies Rules;
export const RULES = {
  "step keys": { ...base, keys: "step", told: false },
  "fresh keys": { ...base, keys: "fresh", told: false },
  "lineage keys": base,
  "split budget": { ...base, money: "pass" },
  "incarnation lease": { ...base, lease: "pass" },
  "empty hands": { ...base, emptyHands: true },
  "pass": { ...base, money: "pass", lease: "pass" },
  "pass untold": { ...base, keys: "fresh", money: "pass", lease: "pass", told: false },
} as const satisfies Record<string, Rules>;
export type RuleName = keyof typeof RULES;

export const EVENTS = ["none", "fork", "rollback", "restore twice", "kill"] as const;
export type EventKind = (typeof EVENTS)[number];

export interface Options {
  mode: Mode;
  rules: Rules;
  event: EventKind;
  seed: number;
  events?: number;
  agents?: number;
  tasks?: number;
  budgetCents?: number;
  /** Processes after a fork, the original included. */
  siblings?: number;
  faults?: boolean;
}

const TURN_CENTS = 12;
const TURN_MS = 3000;
const HEARTBEAT_MS = 10_000;
/** 4 to 8 turns, always the same number for one task. */
const turnsOf = (taskId: string) => 4 + ((Number(taskId.slice(1)) * 7) % 5);
/** Tasks need 6 turns of 7 cents on average. */
export const EXPECTED_CENTS_PER_TASK = 42;
const DEADLINE_MS = 600_000;
/** Snapshots that a restore may use are this old. */
const SNAPSHOT_AGE: [number, number] = [5000, 40_000];
const RESTORE_MS = 500;

interface Part { id: string; cents: number }
interface Memory {
  name: string;
  /** Its incarnation, and with `pass` rules the name of its pass. */
  self: string;
  n: number;
  seq: number;
  tokens: number;
  wallet: Part[];
  /** The money set aside by the last draw, and what is used of it. */
  draw: { id: string; cents: number; used: number } | null;
  hold: Hold | null;
  turn: number;
  dry: number;
  pending: { op: string; key: string; args: any; by: number } | null;
}
interface Process {
  no: number;
  region: string;
  alive: boolean;
  /** Between its first and its last call. Only then do events hit it. */
  ready: boolean;
  killOnTake: boolean;
  mem: Memory;
  past: { t: number; mem: Memory }[];
}
const DEAD = Symbol("dead");
const clone = <T>(v: T): T => structuredClone(v);
const sum = (parts: Part[]) => parts.reduce((s, x) => s + x.cents, 0);

export async function run(o: Options) {
  const { rules } = o;
  const agents = o.agents ?? 40;
  const nTasks = o.tasks ?? agents * 3;
  const tasks = Array.from({ length: nTasks }, (_, i) => ({ id: `t${i}`, area: "x" }));
  const budgetCents = o.budgetCents ?? nTasks * 120;
  const passes = rules.money === "pass" || rules.lease === "pass";
  const w: World = makeWorld(passes ? PassBoard : SwarmBoard, o.mode, o.seed, o.faults ?? true);
  const { clock, rand } = w.sim;
  const T = new Truth();
  const batch = rules.batch ?? 1;
  const drawCents = TURN_CENTS * batch;
  const live = new Set<Process>();
  const running: Promise<void>[] = [];
  let ids = 0;
  let procs = 0;
  let over = false;
  const settled = new Set<string>();
  /** Key of the last call that this process got an answer to. */
  const lastKeys = new WeakMap<Process, string>();

  const save = (p: Process) => {
    if (!p.ready) return;
    const now = clock.now();
    p.past.push({ t: now, mem: clone(p.mem) });
    while (p.past.length > 1 && p.past[0]!.t < now - SNAPSHOT_AGE[1]) p.past.shift();
  };
  const check = (p: Process) => {
    if (!p.alive || over) throw DEAD;
  };
  const nap = async (p: Process, ms: number) => {
    await clock.sleep(ms);
    check(p);
  };
  const newKey = (m: Memory) => (rules.keys === "fresh" ? `r${ids++}` : rules.keys === "step" ? `${m.name}:${m.n++}` : `${m.self}:${m.n++}`);

  /**
   * One call, repeated with its key until there is an answer. `heard` writes
   * down what the answer means, also if the process has died meanwhile.
   * Undefined: the object refused the key, because it belongs to another call.
   */
  const ask = async (p: Process, op: string, args: any, heard?: (v: any, key: string, args: any) => void): Promise<any> => {
    const m = p.mem;
    m.pending ??= { op, args, key: newKey(m), by: p.no };
    save(p);
    const { key, by } = m.pending;
    // After a restore the memory may still wait for the same call; its arguments are the ones that count.
    ({ op, args } = m.pending);
    const t0 = clock.now();
    for (let k = 0; ; k++) {
      try {
        const v = await w.send(p.region, op, args, { key, first: k === 0 && by === p.no && rules.keys !== "step" });
        T.answer(key, v);
        lastKeys.set(p, key);
        heard?.(v, key, args);
        check(p);
        T.time(op, clock.now() - t0);
        m.pending = null;
        save(p);
        return v;
      } catch (e) {
        if (!(e instanceof ElasticError)) throw e;
        check(p);
        if (e.code === "bad_argument") {
          T.clashes++;
          m.pending = null;
          return undefined;
        }
        if (e.code === "threw") throw e;
        T.errors++;
      }
      await nap(p, Math.min(5000, 100 * 2 ** k) * (0.5 + rand()));
    }
  };
  const seq = (m: Memory) => (rules.told ? {} : { seq: m.seq });
  const leaseName = (m: Memory) => (rules.lease === "pass" || rules.emptyHands ? m.self : m.name);

  /** What the server settles when it accepts a pass call: the rest of the last draw. */
  const settleDraw = (m: Memory) => {
    const d = m.draw && { ...m.draw };
    return (v: any, key: string) => {
      if (!d || !v.ok && v.why !== "empty" || settled.has(key)) return;
      settled.add(key);
      T.refund([{ id: d.id, cents: d.cents - d.used }]);
    };
  };

  /** Get a pass of one's own, out of the pass of the process that this one was copied from. */
  const adopt = async (p: Process, from: string, of: number, close: boolean) => {
    const m = p.mem;
    // If this process is itself a copy that was made during this call, it asks for the same name, and is found out at its next call.
    const to = !rules.told && m.pending?.op === "split" ? m.pending.args.to : `${m.name}/${ids++}`;
    if (m.pending?.args.to !== to) m.pending = null;
    m.self = to; // first: the key of this call must be its own
    m.n = 0;
    const r = await ask(p, "split", { from, to, of, close });
    m.seq = 0;
    m.tokens = 0;
    m.draw = null;
    if (rules.lease === "pass") {
      if (r.hold?.taskId !== m.hold?.taskId) m.turn = 0;
      m.hold = r.hold;
    }
    save(p);
  };
  /** A pass call that was not accepted: this process is a copy, or was silent for too long. */
  const refused = async (p: Process, r: any) => {
    if (r === undefined || r.ok || r.why === "empty") return false;
    T.detected++;
    await adopt(p, p.mem.self, 2, false);
    return true;
  };

  const report = (m: Memory, region: string) => void w.send(region, "report", { agent: leaseName(m), tokens: m.tokens }).catch(() => {});

  /** Money for the next turn. "retry": something changed, look again. */
  const fund = async (p: Process): Promise<"ok" | "retry" | "dry"> => {
    const m = p.mem;
    if (rules.money === "wallet") {
      if (sum(m.wallet) >= TURN_CENTS) return "ok";
      const r = await ask(p, "reserve", { cents: TURN_CENTS }, (v, key) => {
        T.grant(key, v.granted);
        if (v.granted && p.killOnTake) stop(p);
      });
      if (r === undefined) return "retry";
      if (r.granted) {
        // The answer to a key is one grant, however many copies of the agent hear it. In their memory it is theirs.
        m.wallet.push({ id: lastKeys.get(p)!, cents: r.granted });
        m.dry = 0;
        return "retry";
      }
      if (++m.dry >= 4) return "dry";
      await nap(p, 500 * (1 + rand()));
      return "retry";
    }
    if (m.draw && m.draw.cents - m.draw.used >= TURN_CENTS) return "ok";
    const settle = settleDraw(m);
    let id = "";
    const r = await ask(p, "draw", { pass: m.self, ...seq(m), used: m.draw?.used ?? 0, cents: drawCents, chunk: drawCents }, (v, key) => {
      settle(v, key);
      id = key;
      if (v.ok) T.grant(key, drawCents);
      if (v.ok && p.killOnTake) stop(p);
    });
    if (r === undefined || (await refused(p, r))) return "retry";
    m.seq = r.seq;
    m.draw = r.ok ? { id, cents: drawCents, used: 0 } : null;
    save(p);
    if (r.ok) return "ok";
    if (++m.dry >= 4) return "dry";
    await nap(p, 500 * (1 + rand()));
    return "retry";
  };

  const finish = async (p: Process, done: boolean) => {
    const m = p.mem;
    const { taskId, fence } = m.hold!;
    const wallet = clone(m.wallet);
    let accepted = false;
    if (rules.lease === "agent") {
      const r = await ask(p, done ? "complete" : "release", { agent: leaseName(m), taskId, fence, refundCents: sum(wallet) }, (v) => {
        const hold = `${taskId}#${fence}`;
        if (!v.accepted || settled.has(hold)) return;
        settled.add(hold); // only the first one is paid back; the board says "accepted" to the others too
        T.refund(wallet);
      });
      accepted = r?.accepted ?? false;
    } else {
      const settle = settleDraw(m);
      const r = await ask(p, "finish", { pass: m.self, ...seq(m), used: m.draw?.used ?? 0, taskId, fence, done, refundCents: sum(wallet) }, (v, key) => {
        if (v.accepted && !settled.has(key)) T.refund(wallet);
        settle(v, key);
        settled.add(key);
      });
      if (r !== undefined && (await refused(p, r))) return;
      if (r) m.seq = r.seq;
      m.draw = null;
      accepted = r?.accepted ?? false;
    }
    if (done) T.finish(taskId, accepted);
    if (done && accepted) T.end = clock.now();
    if (accepted) m.wallet = [];
    m.hold = null;
    m.turn = 0;
    save(p);
  };

  /** False: this agent has nothing left to do. */
  const step = async (p: Process): Promise<boolean> => {
    const m = p.mem;
    if (!m.hold) {
      const r = rules.lease === "agent"
        ? await ask(p, "claimNext", { agent: leaseName(m) }, (v) => void (v.won && p.killOnTake && stop(p)))
        : await ask(p, "claim", { pass: m.self, ...seq(m) }, (v) => void (v.hold && p.killOnTake && stop(p)));
      if (r === undefined || (rules.lease === "pass" && (await refused(p, r)))) return true;
      if (r.seq !== undefined) m.seq = r.seq;
      m.hold = rules.lease === "agent" ? (r.won ? { taskId: r.taskId, area: r.area, fence: r.fence } : null) : r.hold;
      m.turn = 0;
      save(p);
      if (m.hold) return true;
      const s = await w.send(p.region, "status", undefined).catch(() => null);
      check(p);
      if (s && s.done >= s.total) return false;
      await nap(p, TURN_MS * (1 + rand()));
      return true;
    }
    if (m.turn >= turnsOf(m.hold.taskId)) return finish(p, true).then(() => true);

    const t0 = clock.now();
    for (;;) {
      const f = await fund(p);
      if (f === "ok") break;
      if (f === "dry") {
        await finish(p, false);
        T.outOfMoney++;
        return false;
      }
      if (!m.hold) return true;
    }
    T.time("wait for money", clock.now() - t0);
    const { taskId, fence } = m.hold;
    T.works(taskId, fence, p.no);
    // The model call starts now, and is billed whether or not its answer is ever used.
    const cost = 2 + Math.floor(rand() * (TURN_CENTS - 1));
    const from: Part[] = [];
    if (rules.money === "pass") from.push({ id: m.draw!.id, cents: cost });
    else for (let left = cost, i = 0; left > 0; i++) {
      const take = Math.min(left, m.wallet[i]!.cents);
      from.push({ id: m.wallet[i]!.id, cents: take });
      left -= take;
    }
    T.spend(taskId, m.turn, cost, from);
    for (let left = Math.max(TURN_MS / 6, -Math.log(1 - rand()) * TURN_MS); left > 0; left -= HEARTBEAT_MS) {
      report(m, p.region);
      await nap(p, Math.min(left, HEARTBEAT_MS));
    }
    if (rules.money === "pass") m.draw!.used += cost;
    else {
      for (const f of from) m.wallet.find((x) => x.id === f.id)!.cents -= f.cents;
      m.wallet = m.wallet.filter((x) => x.cents > 0);
    }
    m.tokens += cost * 1500;
    m.turn++;
    report(m, p.region);
    save(p);
    return true;
  };

  const stop = (p: Process) => {
    p.alive = false;
    live.delete(p);
  };
  const start = (mem: Memory, region: string, past: Process["past"], copy?: { from: string; of: number; close: boolean }) => {
    const p: Process = { no: procs++, region, alive: true, ready: copy !== undefined, killOnTake: false, mem, past };
    live.add(p);
    running.push((async () => {
      try {
        if (copy) {
          T.copies++;
          if (!rules.told && mem.pending?.op === "split") await adopt(p, "", 2, false);
          else if (rules.told && passes) await adopt(p, copy.from, copy.of, copy.close);
          else if (rules.told) {
            // A call that was under way keeps its old key: a repeat of it must be seen as one.
            Object.assign(mem, { self: `${mem.name}/${ids++}`, n: 0 });
            if (rules.emptyHands) Object.assign(mem, { wallet: [], hold: null, turn: 0, tokens: 0, pending: null });
          }
        } else {
          await nap(p, rand() * 5000);
          if (passes) await ask(p, "open", { pass: mem.self, cents: rules.money === "pass" ? drawCents : 0 });
        }
        p.ready = true;
        save(p);
        while (await step(p));
        p.ready = false;
        if (passes) {
          const settle = settleDraw(mem);
          await ask(p, "quit", { pass: mem.self, ...seq(mem), used: mem.draw?.used ?? 0 }, settle);
        }
      } catch (e) {
        if (e !== DEAD) throw e;
      } finally {
        stop(p);
      }
    })());
    return p;
  };

  /** Something happens to one running agent. False if nobody is there. */
  const happen = (): boolean => {
    const all = [...live].filter((x) => x.ready);
    if (!all.length) return false;
    const p = all[Math.floor(rand() * all.length)]!;
    const place = () => REGIONS[Math.floor(rand() * 5)]!;
    const now = clock.now();
    if (o.event === "kill") {
      p.killOnTake = true;
      return true;
    }
    if (o.event === "fork") {
      const n = o.siblings ?? 3;
      for (let i = 1; i < n; i++) start(clone(p.mem), place(), clone(p.past), { from: p.mem.self, of: n - i + 1, close: false });
      return true;
    }
    const old = p.past.filter((s) => s.t <= now - SNAPSHOT_AGE[0]);
    if (!old.length) return false;
    const s = old[Math.floor(rand() * old.length)]!;
    const killed = p.mem.self;
    stop(p);
    for (let i = 0; i < (o.event === "rollback" ? 1 : 2); i++) {
      const region = i ? place() : rand() < 0.5 ? p.region : place();
      void clock.sleep(RESTORE_MS).then(() => start(clone(s.mem), region, p.past.filter((x) => x.t <= s.t).map(clone), { from: killed, of: 2, close: true }));
    }
    return true;
  };

  return w.sim.run(async () => {
    await w.create({ budgetCents, tasks });
    T.start = clock.now();
    for (let i = 0; i < agents; i++) {
      const name = `a${i}`;
      start({ name, self: `${name}/${ids++}`, n: 0, seq: 0, tokens: 0, wallet: [], draw: null, hold: null, turn: 0, dry: 0, pending: null }, REGIONS[i % 5]!, []);
    }
    const events = o.event === "none" ? 0 : (o.events ?? 10);
    const times = Array.from({ length: events }, () => 10_000 + rand() * 40_000).sort((a, b) => a - b);
    let left = events;
    void (async () => {
      for (const t of times) {
        await clock.sleep(T.start + t - clock.now());
        if (happen()) T.events++;
        left--;
      }
    })();
    void clock.sleep(DEADLINE_MS).then(() => (over = true));
    // Copies may still start after the last agent has stopped.
    while (left > 0 || live.size > 0) await clock.sleep(1000);
    await clock.sleep(RESTORE_MS + 1000);
    while (live.size > 0) await clock.sleep(1000);
    await Promise.all(running);
    await w.calm();
    if (passes) {
      await clock.sleep(LEASE_MS + 2000);
      await w.send("us-east", "sweep", {});
      await clock.sleep(1000);
    }
    const a = await w.audit();
    return { ...count(T, a, budgetCents, nTasks), truth: T, audit: a };
  }, DEADLINE_MS * 3);
}

/** Everything Part 1 counts, for one run. */
export function count(T: Truth, a: { state: any; quantities: any; consistent: boolean }, budgetCents: number, nTasks: number) {
  const { pool, shares, minted, spent } = a.quantities.budget;
  const left = pool + Object.values(shares as Record<string, number>).reduce((x, y) => x + y, 0);
  const grants = [...T.grants.values()];
  const gap = grants.map((g) => g.amount - g.spent - g.refunded);
  // What left the budget and no agent ever heard of, or what the board got back without the record knowing.
  const unknown = budgetCents - left - grants.reduce((s, g) => s + g.amount - g.refunded, 0);
  const goAheads = [...T.goAheads.values()];
  const boardTokens = [...a.state.tokens.entries()].reduce((s: number, [, t]: any) => s + t.value(), 0);
  const done = a.state.done.value() as number;
  return {
    events: T.events,
    copies: T.copies,
    /** "Accepted" said once too often: a second agent process may act on the result. */
    doneTwice: goAheads.reduce((s, n) => s + n - 1, 0),
    neverDone: nTasks - done,
    /** Done on the board, but the agent that did it was gone or rolled back before it heard so. Nobody acts on the result. */
    unheard: done - goAheads.length,
    sharedLeases: [...T.workers.values()].filter((s) => s.size > 1).length,
    refusedFinishes: T.refusedFinishes,
    repeatedCents: T.repeatedCents,
    spentCents: T.spentCents,
    /** Cents that left the budget and were neither used nor returned. */
    strandedCents: gap.filter((x) => x > 0).reduce((s, x) => s + x, 0) + Math.max(0, unknown),
    /** Cents used or returned beyond what was taken: two copies used the same money. */
    overdrawnCents: gap.filter((x) => x < 0).reduce((s, x) => s - x, 0) + Math.max(0, -unknown),
    unknownCents: unknown,
    overBudgetCents: Math.max(0, T.spentCents - budgetCents),
    uncountedTokensPct: T.tokens ? (100 * (T.tokens - boardTokens)) / T.tokens : 0,
    clashes: T.clashes,
    /** Pass calls refused because the caller was a copy, or its pass had ended. */
    detected: T.detected,
    outOfMoney: T.outOfMoney,
    finishSeconds: (T.end - T.start) / 1000,
    /** Promised by the contract. Must be 0. */
    contractBroken: Number(!a.consistent) + Number(left + spent !== minted) + T.keyMismatch,
    /** Rules of the board, which the agents can break: more money in it than it ever had; the done counter disagrees. */
    moneyMinted: Number(left > budgetCents),
    boardBroken: Number([...a.state.tasks.entries()].filter(([, t]: any) => t.status === "done").length !== done),
  };
}
export type Counts = ReturnType<typeof count>;
