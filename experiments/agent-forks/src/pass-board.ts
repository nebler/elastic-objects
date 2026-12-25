/**
 * PassBoard: the swarm board of `examples/agent-swarm/`, plus a pass.
 *
 * A pass is what one running copy of an agent (one *incarnation*) may do: the
 * cents it still has, the task it holds, and until when. The agent keeps only
 * the pass's name. The pass itself stays in the object, so copying the agent's
 * memory does not copy the money or the claim.
 *
 *   open   money from the budget into a new pass
 *   split  a share of one pass becomes a new pass; `close` moves everything
 *   draw   say what the last draw cost, and set aside money for the next model call
 *   claim, finish, quit
 *
 * Every pass call is exclusive. A fork can appear in any region, so only one
 * place can say which of two copies is allowed to go on.
 *
 * The first block of methods is the old board, unchanged in behaviour, so that
 * each remedy can be switched on alone.
 */
import { type View, defineElastic, each, max, quantity, register, table } from "../../../runtime/src/index.js";

export const LEASE_MS = 30_000;
/** A closed pass is remembered this long: a restore from an older snapshot than this starts with nothing. */
export const KEEP_CLOSED_MS = 600_000;

interface Task { area: string; rev: number; status: "open" | "held" | "done"; agent: string; at: number }
export interface Pass {
  parent: string;
  /** Free cents. */
  left: number;
  /** Set aside for the model call that runs now. If the holder dies, it counts as spent. */
  out: number;
  /** Task it holds, or "". */
  task: string;
  /** Number of accepted calls. A copy of the agent that nobody announced is found because its number is old. */
  seq: number;
  at: number;
  /** Set when closed: the pass that took over, or "" if nobody did. */
  heir?: string;
}
export type Hold = { taskId: string; area: string; fence: number };
export type No = { ok: false; why: "copy" | "gone" | "empty" };
type Call = { pass: string; /** Leave it out to switch the check off. */ seq?: number };
type Settle = { agent: string; taskId: string; fence: number; refundCents: number };

export interface Params { budgetCents: number; tasks: { id: string; area: string }[] }

const state = {
  budget: quantity({ typicalTake: 12 }),
  budgetCents: register(0),
  tasks: table<Task>(),
  order: register<string[]>([]),
  done: register(0),
  tokens: each(max()),
  beats: each(max()),
  passes: table<Pass>(),
  /** Cents that dead holders had set aside. Counted as spent. */
  written: register(0),
};
type S = View<typeof state, "exclusive">;

export const PassBoard = defineElastic({
  name: "PassBoard",
  state,
  create(s, { budgetCents, tasks }: Params) {
    s.budget.put(budgetCents);
    s.budgetCents.set(budgetCents);
    s.order.set(tasks.map((t) => t.id));
    for (const t of tasks) s.tasks.set(t.id, { area: t.area, rev: 0, status: "open", agent: "", at: 0 });
  },
  methods: ({ read, merge, exclusive }) => {
    const quiet = (s: S, name: string, at: number, now: number) => now - Math.max(at, s.beats.at(name).peek()) > LEASE_MS;
    const claimable = (s: S, t: Task, now: number) => t.status === "open" || (t.status === "held" && quiet(s, t.agent, t.at, now));
    const settle = (status: "done" | "open") =>
      exclusive({ key: "taskId" }, (s, h: Settle, ctx) => {
        const t = s.tasks.get(h.taskId);
        if (t && t.status === status && t.agent === h.agent && t.rev === h.fence + 1) return { accepted: true };
        if (!t || t.status !== "held" || t.agent !== h.agent || t.rev !== h.fence) return { accepted: false };
        s.budget.put(h.refundCents);
        s.tasks.set(h.taskId, { ...t, rev: t.rev + 1, status, at: ctx.now });
        if (status === "done") s.done.set(s.done.value() + 1);
        return { accepted: true };
      });

    /** The pass this call may use, or why not. */
    const use = (s: S, { pass, seq }: Call): Pass | No => {
      const p = s.passes.get(pass);
      if (!p || p.heir !== undefined) return { ok: false, why: "gone" };
      return seq !== undefined && seq !== p.seq ? { ok: false, why: "copy" } : p;
    };
    const refused = (x: Pass | No): x is No => "ok" in x;
    const hold = (s: S, p: Pass): Hold | null => (p.task ? { taskId: p.task, area: s.tasks.get(p.task)!.area, fence: s.tasks.get(p.task)!.rev } : null);
    const free = (s: S, name: string, taskId: string, now: number) => {
      const t = s.tasks.get(taskId);
      if (t?.status === "held" && t.agent === name) s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "open", agent: "", at: now });
    };
    /** Close a pass. What is free goes to its parent if that is open, else to the budget. */
    const close = (s: S, name: string, p: Pass, now: number, spent = p.out) => {
      const cents = p.left + p.out - spent;
      const up = p.parent ? s.passes.get(p.parent) : undefined;
      if (up && up.heir === undefined) s.passes.set(p.parent, { ...up, left: up.left + cents });
      else s.budget.put(cents);
      if (p.task) free(s, name, p.task, now);
      s.passes.set(name, { ...p, left: 0, out: 0, task: "", at: now, heir: "" });
      return cents;
    };
    /** Expiry: an object has no timer, so whoever asks for something does this first. */
    const sweep = (s: S, now: number) => {
      let back = 0;
      for (const [name] of [...s.passes.entries()]) {
        const p = s.passes.get(name)!; // again: closing a child changes its parent
        if (p.heir !== undefined) {
          if (now - p.at > KEEP_CLOSED_MS) s.passes.delete(name);
        } else if (quiet(s, name, p.at, now)) {
          s.written.set(s.written.value() + p.out);
          back += close(s, name, p, now);
        }
      }
      return back;
    };

    return {
      status: read((s) => ({ total: s.order.peek().length, done: s.done.peek() })),
      report: merge((s, { agent, tokens }: { agent: string; tokens: number }, ctx) => {
        s.tokens.at(agent).raise(tokens);
        s.beats.at(agent).raise(ctx.now);
      }),
      // ---- as on SwarmBoard ----
      reserve: merge((s, { cents }: { cents: number }) => ({ granted: s.budget.take(cents)?.count ?? 0 })),
      claimNext: exclusive((s, { agent }: { agent: string }, ctx) => {
        for (const taskId of s.order.value()) {
          const t = s.tasks.get(taskId)!;
          if (!claimable(s, t, ctx.now)) continue;
          s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "held", agent, at: ctx.now });
          return { won: true as const, taskId, area: t.area, fence: t.rev + 1 };
        }
        return { won: false as const, reason: "none" as const };
      }),
      complete: settle("done"),
      release: settle("open"),

      // ---- passes ----
      open: exclusive((s, { pass, cents }: { pass: string; cents: number }, ctx) => {
        sweep(s, ctx.now);
        if (s.passes.get(pass)) throw new Error(`pass ${pass} exists`);
        const got = cents > 0 ? (s.budget.take(cents)?.count ?? 0) : 0;
        s.passes.set(pass, { parent: "", left: got, out: 0, task: "", seq: 0, at: ctx.now });
        return { left: got, seq: 0 };
      }),
      /**
       * `of`: the new pass gets 1/of of what is free. `close`: `from` is dead, so
       * the new pass gets everything, the task too. If somebody else has already
       * taken over from `from`, the new pass gets a share of the heir's money
       * and not the task. The new pass never gets more than there is.
       */
      split: exclusive((s, { from, to, of, close: end }: { from: string; to: string; of: number; close: boolean }, ctx) => {
        if (s.passes.get(to)) throw new Error(`pass ${to} exists`);
        let name = from;
        let p = s.passes.get(name);
        for (; p?.heir; p = s.passes.get(name)) name = p.heir;
        const alive = p && p.heir === undefined ? p : undefined;
        const all = end && name === from && alive !== undefined;
        const share = !alive ? 0 : all ? alive.left : Math.floor(alive.left / Math.max(2, of));
        const mine: Pass = { parent: !alive ? "" : all ? alive.parent : name, left: share, out: 0, task: all ? alive.task : "", seq: 0, at: ctx.now };
        if (all) {
          s.written.set(s.written.value() + alive.out);
          s.passes.set(name, { ...alive, left: 0, out: 0, task: "", at: ctx.now, heir: to });
          if (alive.task) {
            const t = s.tasks.get(alive.task)!;
            s.tasks.set(alive.task, { ...t, rev: t.rev + 1, agent: to, at: ctx.now });
          }
        } else if (alive) s.passes.set(name, { ...alive, left: alive.left - share });
        s.passes.set(to, mine);
        // A row written in this run is seen by `get`, so the fence is the new one.
        return { left: share, seq: 0, hold: hold(s, mine) };
      }),
      /** `used`: what the last draw cost. `chunk`: how much to fetch from the budget if the pass is empty; 0 = never. */
      draw: exclusive((s, c: Call & { used: number; cents: number; chunk: number }, ctx) => {
        const p = use(s, c);
        if (refused(p)) return p;
        let left = p.left + Math.max(0, p.out - c.used);
        if (left < c.cents && c.chunk > 0) left += (s.budget.take(Math.max(c.chunk, c.cents - left)) ?? s.budget.take(c.cents - left))?.count ?? 0;
        const ok = left >= c.cents;
        s.passes.set(c.pass, { ...p, left: ok ? left - c.cents : left, out: ok ? c.cents : 0, seq: p.seq + 1, at: ctx.now });
        return ok ? { ok, seq: p.seq + 1 } : { ok, why: "empty" as const, seq: p.seq + 1 };
      }),
      claim: exclusive((s, c: Call, ctx) => {
        sweep(s, ctx.now);
        const p = use(s, c);
        if (refused(p)) return p;
        let task = p.task;
        for (const id of task ? [] : s.order.value()) {
          const t = s.tasks.get(id)!;
          // A task that a pass holds is freed by closing the pass, and by nothing else: two clocks for one lease would disagree.
          if (t.status !== "open") continue;
          s.tasks.set(id, { ...t, rev: t.rev + 1, status: "held", agent: c.pass, at: ctx.now });
          task = id;
          break;
        }
        const now = { ...p, task, seq: p.seq + 1, at: ctx.now };
        s.passes.set(c.pass, now);
        return { ok: true as const, seq: now.seq, hold: hold(s, now) };
      }),
      /** Settles the last draw too. `done: false` gives the task back. */
      finish: exclusive((s, c: Call & { used: number; taskId: string; fence: number; done: boolean; /** Of a wallet kept outside the pass. */ refundCents?: number }, ctx) => {
        const p = use(s, c);
        if (refused(p)) return p;
        const t = s.tasks.get(c.taskId);
        const accepted = p.task === c.taskId && t?.status === "held" && t.agent === c.pass && t.rev === c.fence;
        if (accepted) {
          s.tasks.set(c.taskId, { ...t, rev: t.rev + 1, status: c.done ? "done" : "open", at: ctx.now });
          if (c.done) s.done.set(s.done.value() + 1);
          if (c.refundCents) s.budget.put(c.refundCents);
        }
        s.passes.set(c.pass, { ...p, left: p.left + Math.max(0, p.out - c.used), out: 0, task: accepted ? "" : p.task, seq: p.seq + 1, at: ctx.now });
        return { ok: true as const, seq: p.seq + 1, accepted };
      }),
      quit: exclusive((s, c: Call & { used: number }, ctx) => {
        const p = use(s, c);
        if (refused(p)) return p;
        return { ok: true as const, back: close(s, c.pass, p, ctx.now, Math.min(p.out, c.used)) };
      }),
      sweep: exclusive((s, _: {}, ctx) => ({ back: sweep(s, ctx.now) })),
    };
  },
});
