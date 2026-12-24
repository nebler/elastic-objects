/**
 * Scripted agents. No LLM is called: a "turn" is a random sleep with a random
 * cost. The same agents drive every backend, in virtual or real time.
 *
 * One task:  open → claim → N × (reserve if the wallet is short, status,
 *            findings, report in the background, think, maybe a finding) → complete
 *
 * The driver keeps its own record of what each agent was told and what it
 * spent. The invariants are checked against that record, not the object's state.
 */
import type { Clock, Rand } from "../../runtime/src/core/clock.js";
import { type CallOptions, ElasticError, type Stub } from "../../runtime/src/index.js";
import { type Claim, SwarmBoard } from "./swarm-board.js";

export type BoardStub = Stub<(typeof SwarmBoard)["methods"]>;

export interface Backend {
  clock: Clock;
  rand: Rand;
  /** The board as an agent in `region` sees it. */
  board(region: string): BoardStub;
}

export interface SwarmOptions {
  agents: number;
  tasks: { id: string; area: string }[];
  /** Mean think time per turn. Real turns take seconds; tasks here are short. */
  turnMs: number;
  turns: [min: number, max: number];
  /** "pick": choose from a stale `open` read. "next": let the leader choose. */
  claim: "pick" | "next";
  /** Chance that an agent dies silently during a task. */
  crash: number;
  /** Agents start spread over this long. */
  rampMs: number;
  /** Give up after this long. */
  deadlineMs: number;
  onTick?: (r: Recorder, now: number) => void;
}

/** Worst-case and actual cost of one turn, in cents. */
export const MAX_TURN_CENTS = 12;
const HEARTBEAT_MS = 10_000;
const turnCents = (r: Rand) => 2 + Math.floor(r() * (MAX_TURN_CENTS - 1));

/** Share of agents per region. */
export const REGION_MIX: [string, number][] = [["us-east", 0.35], ["eu", 0.25], ["us-west", 0.15], ["asia", 0.15], ["sa", 0.1]];

interface Hold { taskId: string; agent: string; fence: number; at: number; end?: "done" | "released" | "crashed" | "fenced" }

export class Recorder {
  start = 0;
  end = 0;
  ops: Record<string, number> = {};
  refused: Record<string, number> = {};
  errors: Record<string, number> = {};
  latency: Record<string, number[]> = {};
  holds = new Map<string, Hold>();
  conflicts = 0;
  claimsWon = 0;
  doubleFences = 0;
  completes = new Map<string, number>();
  spentCents = 0;
  budgetHalted = 0;
  crashed = 0;
  /** Running token total each agent last got acknowledged. */
  ackedTokens = new Map<string, number>();
  completed = 0;

  report(budgetCents: number) {
    const total = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0);
    // Holds that overlap an earlier hold whose agent was alive and still working.
    const byTask = new Map<string, Hold[]>();
    for (const h of this.holds.values()) (byTask.get(h.taskId) ?? byTask.set(h.taskId, []).get(h.taskId)!).push(h);
    let evictedLive = 0;
    for (const hs of byTask.values()) {
      hs.sort((a, b) => a.fence - b.fence);
      for (let i = 1; i < hs.length; i++) if (hs[i - 1]!.end !== "released" && hs[i - 1]!.end !== "crashed") evictedLive++;
    }
    const lat = (group: string, p: number) => {
      const xs = Object.entries(this.latency).filter(([op]) => (op === "reserve" ? "reserve" : SwarmBoard.core.classOf(op)) === group).flatMap(([, v]) => v).sort((a, b) => a - b);
      return xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor(p * xs.length))]!) : 0;
    };
    const seconds = (this.end - this.start) / 1000;
    const ok = total(this.ops);
    return {
      wallSeconds: Math.round(seconds * 10) / 10,
      completed: this.completed,
      opsPerSec: Math.round(ok / seconds),
      ok,
      refused: total(this.refused),
      errors: total(this.errors),
      conflicts: this.conflicts,
      conflictRate: this.conflicts / Math.max(1, this.conflicts + this.claimsWon),
      doubleClaimed: this.doubleFences + [...this.completes.values()].filter((n) => n > 1).length,
      evictedLive,
      spentCents: this.spentCents,
      overspendCents: Math.max(0, this.spentCents - budgetCents),
      budgetHalted: this.budgetHalted,
      crashed: this.crashed,
      p50: { read: lat("read", 0.5), merge: lat("merge", 0.5), reserve: lat("reserve", 0.5), exclusive: lat("exclusive", 0.5) },
      p99: { read: lat("read", 0.99), merge: lat("merge", 0.99), reserve: lat("reserve", 0.99), exclusive: lat("exclusive", 0.99) },
    };
  }
}

export type Report = ReturnType<Recorder["report"]>;

export function makeTasks(n: number, areas = Math.max(5, Math.ceil(n / 20))) {
  return Array.from({ length: n }, (_, i) => ({ id: `t${i}`, area: `area${i % areas}` }));
}

function regionFor(i: number, n: number): string {
  let x = (i + 0.5) / n;
  for (const [r, w] of REGION_MIX) if ((x -= w) <= 0) return r;
  return REGION_MIX[0]![0];
}

export async function runSwarm(b: Backend, o: SwarmOptions): Promise<Recorder> {
  const { clock, rand } = b;
  const rec = new Recorder();
  rec.start = rec.end = clock.now();
  const over = () => clock.now() - rec.start > o.deadlineMs;
  let ticking = true;
  if (o.onTick) void (async () => { while (ticking) { await clock.sleep(5000); if (ticking) o.onTick!(rec, clock.now()); } })();

  type Method = keyof BoardStub;
  /** One attempt. Refusals and errors are counted and come back as undefined. */
  const once = async <T>(op: Method, f: () => Promise<T>): Promise<T | undefined> => {
    const t0 = clock.now();
    try {
      const value = await f();
      rec.ops[op] = (rec.ops[op] ?? 0) + 1;
      (rec.latency[op] ??= []).push(clock.now() - t0);
      return value;
    } catch (e) {
      const bucket = e instanceof ElasticError && e.code === "overloaded" ? rec.refused : rec.errors;
      bucket[op] = (bucket[op] ?? 0) + 1;
      return undefined;
    }
  };
  let calls = 0;
  /** Retry with backoff. The key makes it safe: however often it is sent, the call runs once. */
  const must = async <T>(op: Method, f: (o: CallOptions) => Promise<T>): Promise<T | undefined> => {
    const key = `c${calls++}`;
    for (let k = 0; !over(); k++) {
      const v = await once(op, () => f({ key, first: k === 0 }));
      if (v !== undefined) return v;
      await clock.sleep(Math.min(5000, 100 * 2 ** k) * (0.5 + rand()));
    }
    return undefined;
  };

  const agent = async (i: number) => {
    const id = `a${i}`;
    const board = b.board(regionFor(i, o.agents));
    let tokens = 0;
    let wallet = 0;
    await clock.sleep(rand() * o.rampMs);

    /** Top the wallet up to one worst-case turn. False if the budget is gone. */
    const fund = async () => {
      for (let k = 0; wallet < MAX_TURN_CENTS && k < 4; k++) {
        const r = await must("reserve", (o) => board.reserve({ cents: MAX_TURN_CENTS }, o));
        if (!r) return false;
        wallet += r.granted;
        // "Exhausted" can be early (shares are spread out), so ask a few times.
        if (r.granted === 0) await clock.sleep(500 * (1 + rand()));
      }
      return wallet >= MAX_TURN_CENTS;
    };

    while (!over()) {
      let won: Claim | undefined;
      if (o.claim === "next") won = await must("claimNext", (o) => board.claimNext({ agent: id }, o));
      else {
        const open = await must("open", () => board.open({ limit: 8, offset: Math.floor(rand() * o.tasks.length) }));
        if (open?.length) {
          const taskId = open[Math.floor(rand() * open.length)]!;
          won = await must("claim", (o) => board.claim({ agent: id, taskId }, o));
          if (won && !won.won) { rec.conflicts++; continue; }
        }
      }
      if (!won?.won) {
        const s = await once("status", () => board.status());
        if (s && s.done >= s.total) return;
        await clock.sleep(o.turnMs * (1 + rand())); // everything is taken; a holder may still die
        continue;
      }
      const { taskId, area, fence } = won;
      const hold: Hold = { taskId, agent: id, fence, at: clock.now() };
      const prev = rec.holds.get(`${taskId}#${fence}`);
      if (prev && prev.agent !== id) rec.doubleFences++;
      rec.holds.set(`${taskId}#${fence}`, hold);
      rec.claimsWon++;

      const turns = o.turns[0] + Math.floor(rand() * (o.turns[1] - o.turns[0] + 1));
      const diesAt = rand() < o.crash ? Math.floor(rand() * turns) : -1;
      for (let t = 0; t < turns; t++) {
        if (t === diesAt) { hold.end = "crashed"; rec.crashed++; return; }
        if (!(await fund())) {
          hold.end = "released";
          await must("release", (o) => board.release({ agent: id, taskId, fence, refundCents: wallet }, o));
          rec.budgetHalted++;
          return;
        }
        await once("status", () => board.status());
        await once("findings", () => board.findings({ area }));
        // Think, with a report at the start and every 10 s, so that one long model
        // call does not look like a dead agent.
        for (let left = Math.max(o.turnMs / 6, -Math.log(1 - rand()) * o.turnMs); left > 0; left -= HEARTBEAT_MS) {
          const total = tokens;
          void once("report", async () => (await board.report({ agent: id, tokens: total }), true)).then((ok) => {
            if (ok) rec.ackedTokens.set(id, Math.max(rec.ackedTokens.get(id) ?? 0, total));
          });
          await clock.sleep(Math.min(left, HEARTBEAT_MS));
        }
        const cost = turnCents(rand);
        wallet -= cost;
        rec.spentCents += cost;
        tokens += cost * 1500;
        if (rand() < 0.3) await once("finding", () => board.finding({ agent: id, area, key: `f${Math.floor(rand() * 12)}` }));
      }
      const done = await must("complete", (o) => board.complete({ agent: id, taskId, fence, refundCents: wallet }, o));
      if (done?.accepted) {
        hold.end = "done";
        wallet = 0; // refunded
        rec.completes.set(taskId, (rec.completes.get(taskId) ?? 0) + 1);
        rec.completed++;
        rec.end = clock.now();
      } else hold.end = "fenced"; // evicted: keep the wallet for the next task
    }
  };

  await Promise.all(Array.from({ length: o.agents }, (_, i) => agent(i)));
  ticking = false;
  if (rec.completed < o.tasks.length) rec.end = clock.now();
  return rec;
}
