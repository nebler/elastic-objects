/** The v1 object (examples/agent-swarm/swarm-board.ts) in the v2 API. */
import { defineElastic, each, max, quantity, register, set, table } from "./elastic.js";

interface Task {
  area: string;
  /** Bumped by every transition. The rev of a claim is its fencing number. */
  rev: number;
  status: "open" | "held" | "done";
  agent: string;
  at: number;
}
export type Claim = { won: true; taskId: string; area: string; fence: number } | { won: false; reason: "taken" | "none" };
type Hold = { agent: string; taskId: string; fence: number; refundCents: number };

/** Far longer than gossip lag: the leader sees heartbeats late. */
export const LEASE_MS = 30_000;
const claimable = (t: Task, lastBeat: number, now: number) => t.status === "open" || (t.status === "held" && now - Math.max(t.at, lastBeat) > LEASE_MS);

export const SwarmBoard = defineElastic({
  name: "SwarmBoard",
  state: {
    budget: quantity({ typicalTake: 12 }),
    budgetCents: register(0),
    tasks: table<Task>(),
    tokens: each(max()),
    beats: each(max()),
    findings: each(each(set<string>())), // area -> finding -> agents
  },
  create(s, p: { budgetCents: number; tasks: { id: string; area: string }[] }) {
    s.budget.put(p.budgetCents);
    s.budgetCents.set(p.budgetCents);
    for (const t of p.tasks) s.tasks.set(t.id, { area: t.area, rev: 0, status: "open", agent: "", at: 0 });
  },
  methods: ({ read, merge, exclusive }) => {
    const settle = (status: "done" | "open") =>
      exclusive({ key: "taskId" }, (s, h: Hold, ctx) => {
        const t = s.tasks.get(h.taskId);
        if (t && t.status === status && t.agent === h.agent && t.rev === h.fence + 1) return { accepted: true };
        if (!t || t.status !== "held" || t.agent !== h.agent || t.rev !== h.fence) return { accepted: false };
        if (h.refundCents > 0) s.budget.put(h.refundCents);
        s.tasks.set(h.taskId, { ...t, rev: t.rev + 1, status, at: ctx.now });
        return { accepted: true };
      });

    return {
      status: read((s) => {
        const tasks = [...s.tasks.peekEntries()];
        const budgetCents = s.budgetCents.peek();
        return { total: tasks.length, done: tasks.filter(([, t]) => t.status === "done").length, budgetCents, reservedCents: budgetCents - s.budget.peek() };
      }),
      open: read((s, { limit, offset }: { limit: number; offset: number }, ctx) => {
        const free = [...s.tasks.peekEntries()].filter(([, t]) => claimable(t, s.beats.at(t.agent).peek(), ctx.now)).map(([id]) => id);
        return [...free.slice(offset % (free.length || 1)), ...free].slice(0, limit);
      }),
      findings: read((s, { area }: { area: string }) => [...s.findings.at(area).peekEntries()].map(([key, by]) => ({ key, votes: by.peek().size }))),
      leaderboard: read((s, { top }: { top: number }) =>
        [...s.tokens.peekEntries()].map(([agent, t]) => ({ agent, tokens: t.peek() })).sort((a, b) => b.tokens - a.tokens).slice(0, top),
      ),

      report: merge((s, { agent, tokens }: { agent: string; tokens: number }, ctx) => {
        s.tokens.at(agent).raise(tokens);
        s.beats.at(agent).raise(ctx.now);
      }),
      finding: merge((s, { agent, area, key }: { agent: string; area: string; key: string }) => {
        const votes = s.findings.at(area).at(key);
        const looksNew = votes.peek().size === 0; // a merge can answer now; peek says how far to trust it
        votes.add(agent);
        return { looksNew };
      }),
      reserve: merge((s, { cents }: { cents: number }) => ({ granted: s.budget.take(cents)?.count ?? 0 })),

      claim: exclusive({ key: "taskId" }, (s, { agent, taskId }: { agent: string; taskId: string }, ctx): Claim => {
        const t = s.tasks.get(taskId);
        if (!t || !claimable(t, s.beats.at(t.agent).peek(), ctx.now)) return { won: false, reason: "taken" };
        s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "held", agent, at: ctx.now });
        return { won: true, taskId, area: t.area, fence: t.rev + 1 };
      }),
      claimNext: exclusive((s, { agent }: { agent: string }, ctx): Claim => {
        for (const [taskId, t] of s.tasks.entries()) {
          if (!claimable(t, s.beats.at(t.agent).peek(), ctx.now)) continue;
          s.tasks.set(taskId, { ...t, rev: t.rev + 1, status: "held", agent, at: ctx.now });
          return { won: true, taskId, area: t.area, fence: t.rev + 1 };
        }
        return { won: false, reason: "none" };
      }),
      complete: settle("done"),
      release: settle("open"),
    };
  },
});
