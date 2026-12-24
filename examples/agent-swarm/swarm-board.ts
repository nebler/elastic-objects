/**
 * SwarmBoard: the shared state of a fleet of coding agents, as one elastic object.
 *
 *  read       status, open, findings, leaderboard   nearest copy, slightly stale
 *  merge      report, finding                       nearest copy, gossiped
 *             reserve                               takes cents of LLM budget from this copy's share
 *  exclusive  claim, claimNext, complete, release   ordered at the leader
 */
import { type Settled, defineElastic, each, max, quantity, register, set, table } from "../../runtime/src/index.js";

interface Task {
  area: string;
  /** Bumped by every transition. The rev of a claim is its fencing number. */
  rev: number;
  status: "open" | "held" | "done";
  agent: string;
  /** Leader time of the transition. */
  at: number;
}

export interface SwarmParams {
  budgetCents: number;
  tasks: { id: string; area: string }[];
}
export type Claim = { won: true; taskId: string; area: string; fence: number } | { won: false; reason: "taken" | "none" };
type Hold = { agent: string; taskId: string; fence: number; refundCents: number };

/**
 * A holder silent for this long loses its task. The leader sees heartbeats
 * late (they are merges), so this must be far larger than gossip lag. The
 * fence keeps a wrongly evicted agent from completing a task it lost.
 */
export const LEASE_MS = 30_000;

const claimable = (t: Task, lastBeat: (agent: string) => number, now: number) =>
  t.status === "open" || (t.status === "held" && now - Math.max(t.at, lastBeat(t.agent)) > LEASE_MS);

export const SwarmBoard = defineElastic({
  name: "SwarmBoard",
  state: {
    budget: quantity({ typicalTake: 12 }),
    budgetCents: register(0),
    tasks: table<Task>(),
    /** Task ids in their given order: a read can start anywhere in it. */
    order: register<string[]>([]),
    done: register(0),
    /** An agent sends its running total, so a report may be repeated, late or lost. */
    tokens: each(max()),
    beats: each(max()),
    /** area -> finding -> the agents that found it */
    findings: each(each(set<string>())),
  },
  create(s, { budgetCents, tasks }: SwarmParams) {
    s.budget.put(budgetCents);
    s.budgetCents.set(budgetCents);
    s.order.set(tasks.map((t) => t.id));
    for (const t of tasks) s.tasks.set(t.id, { area: t.area, rev: 0, status: "open", agent: "", at: 0 });
  },

  methods: ({ read, merge, exclusive }) => {
    /** Finish a hold. A repeated call is acknowledged again but refunds nothing. */
    const settle = (status: "done" | "open") =>
      exclusive({ key: "taskId" }, (s, h: Hold, ctx) => {
        const t = s.tasks.get(h.taskId);
        if (t && t.status === status && t.agent === h.agent && t.rev === h.fence + 1) return { accepted: true };
        if (!t || t.status !== "held" || t.agent !== h.agent || t.rev !== h.fence) return { accepted: false };
        s.budget.put(h.refundCents);
        s.tasks.set(h.taskId, { ...t, rev: t.rev + 1, status, at: ctx.now });
        if (status === "done") s.done.set(s.done.value() + 1);
        return { accepted: true };
      });

    return {
      status: read((s) => ({ total: s.order.peek().length, done: s.done.peek(), budgetCents: s.budgetCents.peek(), reservedCents: s.budgetCents.peek() - s.budget.peek() })),
      /** Up to `limit` claimable task ids, starting at a caller-chosen offset so agents spread out. */
      open: read((s, { limit, offset }: { limit: number; offset: number }, ctx) => {
        const ids = s.order.peek();
        const out: string[] = [];
        for (let i = 0; i < ids.length && out.length < limit; i++) {
          const id = ids[(offset + i) % ids.length]!;
          if (claimable(s.tasks.peek(id)!, (a) => s.beats.at(a).peek(), ctx.now)) out.push(id);
        }
        return out;
      }),
      findings: read((s, { area }: { area: string }) => [...s.findings.at(area).peekEntries()].map(([key, by]) => ({ key, votes: by.peekSize() }))),
      leaderboard: read((s, { top }: { top: number }) =>
        [...s.tokens.peekEntries()].map(([agent, t]) => ({ agent, tokens: t.peek() })).sort((a, b) => b.tokens - a.tokens).slice(0, top),
      ),

      /** Heartbeat plus the agent's running token total (never "+n"). */
      report: merge((s, { agent, tokens }: { agent: string; tokens: number }, ctx) => {
        s.tokens.at(agent).raise(tokens);
        s.beats.at(agent).raise(ctx.now);
      }),
      /** The key identifies the content, so two agents finding the same thing add votes, not duplicates. */
      finding: merge((s, { agent, area, key }: { agent: string; area: string; key: string }) => {
        const votes = s.findings.at(area).at(key);
        const looksNew = votes.peekSize() === 0; // a hint: another region may have it already
        votes.add(agent);
        return { looksNew };
      }),
      /** Reserve the worst-case cost of a model call before making it. Unused cents go back with complete / release. */
      reserve: merge((s, { cents }: { cents: number }) => ({ granted: s.budget.take(cents)?.count ?? 0 })),

      /** Claim one task picked from a (possibly stale) `open` read. Exactly one agent wins. */
      claim: exclusive({ key: "taskId" }, (s, { agent, taskId }: { agent: string; taskId: string }, ctx): Claim => {
        const t = s.tasks.get(taskId);
        if (!t || !claimable(t, (a) => s.beats.at(a).peek(), ctx.now)) return { won: false, reason: "taken" };
        s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "held", agent, at: ctx.now });
        return { won: true, taskId, area: t.area, fence: t.rev + 1 };
      }),
      /** Let the leader pick: never a conflict. */
      claimNext: exclusive((s, { agent }: { agent: string }, ctx): Claim => {
        for (const taskId of s.order.value()) {
          const t = s.tasks.get(taskId)!;
          if (!claimable(t, (a) => s.beats.at(a).peek(), ctx.now)) continue;
          s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "held", agent, at: ctx.now });
          return { won: true, taskId, area: t.area, fence: t.rev + 1 };
        }
        return { won: false, reason: "none" };
      }),
      complete: settle("done"),
      release: settle("open"),
    };
  },

  summary: (s) => ({ total: s.order.peek().length, done: s.done.peek(), reservedCents: s.budgetCents.peek() - s.budget.peek() }),
});

export type Board = Settled<typeof SwarmBoard>;
