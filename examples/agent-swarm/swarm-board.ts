/**
 * SwarmBoard: the shared state of a fleet of coding agents, as one elastic object.
 *
 *  read       status, open, findings, leaderboard   nearest copy, slightly stale
 *  merge      report, finding                       nearest copy, gossiped
 *  escrow     reserve                               cents of LLM budget from this copy's share
 *  exclusive  claim, claimNext, complete, release   ordered at the leader
 *
 * Which lattice each field is:
 *
 *  - tasks, order   written once at init. `order` is the list of task ids, so that
 *               reads need not walk the whole map
 *  - slots      per-task register, highest `rev` wins. Only the leader writes
 *               it, so two different values never share a rev.
 *  - tokens     max-map keyed by *agent*, not by replica. An agent is the only
 *               writer of its own total and sends the running total, so a
 *               report may be retried, reordered or dropped without miscounting.
 *  - beats      max-map: agent -> last heartbeat
 *  - findings   area -> finding -> set of agents that found it (grow-only)
 *  - reserved   G-counter keyed by replica: cents taken out of escrow
 *  - done, refunded   leader-only running totals, joined by max
 */
import { defineElastic, lattice } from "../../runtime/src/core/define.js";

export interface Slot {
  /** Bumped by every transition. The rev of a claim is its fencing token. */
  rev: number;
  status: "open" | "held" | "done";
  agent: string;
  /** Leader time of the transition. */
  at: number;
}

export interface Board {
  budget: number;
  tasks: Record<string, { area: string }>;
  order: string[];
  slots: Record<string, Slot>;
  tokens: Record<string, number>;
  beats: Record<string, number>;
  findings: Record<string, Record<string, Record<string, true>>>;
  reserved: Record<string, number>;
  done: number;
  refunded: number;
}

export interface SwarmParams {
  budgetCents: number;
  tasks: { id: string; area: string }[];
}

export type ClaimResult = { won: true; taskId: string; area: string; fence: number } | { won: false; reason: "taken" | "none" };
export type ReserveResult = { granted: number };
export type StatusResult = { total: number; done: number; budgetCents: number; reservedCents: number };
type Hold = { agent: string; taskId: string; fence: number; refundCents: number };

/**
 * A holder silent for this long loses its task. The leader sees heartbeats
 * late (they are merges), so this must be far larger than gossip lag. The
 * fence keeps a wrongly evicted agent from completing a task it lost.
 */
export const LEASE_MS = 30_000;

const empty = (): Board => ({ budget: 0, tasks: {}, order: [], slots: {}, tokens: {}, beats: {}, findings: {}, reserved: {}, done: 0, refunded: 0 });

function claimable(s: Board, id: string, now: number): boolean {
  const slot = s.slots[id];
  if (!slot || slot.status === "open") return true;
  return slot.status === "held" && now - Math.max(slot.at, s.beats[slot.agent] ?? 0) > LEASE_MS;
}

function take(s: Board, taskId: string, agent: string, now: number): { result: ClaimResult; delta: Board } {
  const rev = (s.slots[taskId]?.rev ?? 0) + 1;
  return {
    result: { won: true, taskId, area: s.tasks[taskId]!.area, fence: rev },
    delta: { ...empty(), slots: { [taskId]: { rev, status: "held", agent, at: now } } },
  };
}

/** Finish a hold. A repeated call is acknowledged again but refunds nothing. */
function settle(s: Board, h: Hold, status: "done" | "open", now: number, mint: (n: number) => void) {
  const slot = s.slots[h.taskId];
  if (slot && slot.status === status && slot.agent === h.agent && slot.rev === h.fence + 1) return { result: { accepted: true } };
  if (!slot || slot.status !== "held" || slot.agent !== h.agent || slot.rev !== h.fence) return { result: { accepted: false } };
  const refund = Math.max(0, Math.floor(h.refundCents));
  mint(refund);
  return {
    result: { accepted: true },
    delta: {
      ...empty(),
      slots: { [h.taskId]: { rev: slot.rev + 1, status, agent: h.agent, at: now } },
      done: status === "done" ? s.done + 1 : 0,
      refunded: refund ? s.refunded + refund : 0,
    },
  };
}

export const SwarmBoard = defineElastic<Board, SwarmParams>({
  name: "SwarmBoard",
  state: empty,
  init: ({ budgetCents, tasks }) => ({
    ...empty(),
    budget: budgetCents,
    tasks: Object.fromEntries(tasks.map((t) => [t.id, { area: t.area }])),
    order: tasks.map((t) => t.id),
  }),
  join(a, b) {
    a.budget = Math.max(a.budget, b.budget);
    a.done = Math.max(a.done, b.done);
    a.refunded = Math.max(a.refunded, b.refunded);
    lattice.union(a.tasks, b.tasks);
    if (a.order.length === 0) a.order = b.order; // never modified, so sharing it is fine
    for (const id in b.slots) if (b.slots[id]!.rev > (lattice.get(a.slots, id)?.rev ?? 0)) lattice.put(a.slots, id, b.slots[id]!);
    lattice.maxMap(a.tokens, b.tokens);
    lattice.maxMap(a.beats, b.beats);
    lattice.maxMap(a.reserved, b.reserved);
    // Nested maps are copied into fresh objects: `a` must not alias `b`. Keys come
    // from agents, so `into[key] ??= {}` would find Object.prototype for "constructor".
    for (const area in b.findings) {
      const into = lattice.child(a.findings, area);
      for (const key in b.findings[area]) lattice.union(lattice.child(into, key), b.findings[area]![key]!);
    }
    return a;
  },

  read: {
    status: (s): StatusResult => ({
      total: s.order.length,
      done: s.done,
      budgetCents: s.budget,
      reservedCents: lattice.sum(s.reserved) - s.refunded,
    }),
    /** Up to `limit` claimable task ids, starting at a caller-chosen offset so agents spread out. */
    open: (s, { limit, offset }: { limit: number; offset: number }, ctx) => {
      const ids = s.order;
      const out: string[] = [];
      for (let i = 0; i < ids.length && out.length < limit; i++) {
        const id = ids[(offset + i) % ids.length]!;
        if (claimable(s, id, ctx.now)) out.push(id);
      }
      return out;
    },
    findings: (s, { area }: { area: string }) =>
      Object.entries(s.findings[area] ?? {}).map(([key, by]) => ({ key, votes: Object.keys(by).length })),
    leaderboard: (s, { top }: { top: number }) =>
      Object.entries(s.tokens).sort((x, y) => y[1] - x[1]).slice(0, top).map(([agent, tokens]) => ({ agent, tokens })),
  },

  merge: {
    /** Heartbeat plus the agent's running token total (never "+n"). */
    report: (_s, { agent, tokens }: { agent: string; tokens: number }, ctx) => ({
      ...empty(),
      tokens: { [agent]: tokens },
      beats: { [agent]: ctx.now },
    }),
    /** The key identifies the content, so two agents finding the same thing add votes, not duplicates. */
    finding: (_s, { agent, area, key }: { agent: string; area: string; key: string }) => ({
      ...empty(),
      findings: { [area]: { [key]: { [agent]: true } } },
    }),
  },

  escrow: {
    total: ({ budgetCents }) => budgetCents,
    ops: {
      /** Reserve the worst-case cost of a call before making it. Unused cents go back with complete / release. */
      reserve: {
        take: ({ cents }: { cents: number }) => cents,
        apply: (s, _args, tokens, ctx) => ({
          result: { granted: tokens.length } satisfies ReserveResult,
          delta: { ...empty(), reserved: { [ctx.replica]: (s.reserved[ctx.replica] ?? 0) + tokens.length } },
        }),
        exhausted: (): ReserveResult => ({ granted: 0 }),
      },
    },
  },

  exclusive: {
    /** Claim one task picked from a (possibly stale) `open` read. Exactly one agent wins. */
    claim: (s, { agent, taskId }: { agent: string; taskId: string }, ctx) => {
      const slot = s.slots[taskId];
      if (slot?.status === "held" && slot.agent === agent) {
        return { result: { won: true, taskId, area: s.tasks[taskId]!.area, fence: slot.rev } }; // retry of a won claim
      }
      if (!s.tasks[taskId] || !claimable(s, taskId, ctx.now)) return { result: { won: false, reason: "taken" } };
      return take(s, taskId, agent, ctx.now);
    },
    /** Let the leader pick: never a conflict. */
    claimNext: (s, { agent }: { agent: string }, ctx) => {
      let free: string | undefined;
      for (const id of s.order) {
        const slot = s.slots[id];
        if (slot?.status === "held" && slot.agent === agent) {
          return { result: { won: true, taskId: id, area: s.tasks[id]!.area, fence: slot.rev } };
        }
        if (free === undefined && claimable(s, id, ctx.now)) free = id;
      }
      return free === undefined ? { result: { won: false, reason: "none" } } : take(s, free, agent, ctx.now);
    },
    complete: (s, h: Hold, ctx) => settle(s, h, "done", ctx.now, ctx.mint),
    release: (s, h: Hold, ctx) => settle(s, h, "open", ctx.now, ctx.mint),
  },

  summary: (s) => ({
    total: s.order.length,
    done: s.done,
    reservedCents: lattice.sum(s.reserved) - s.refunded,
    tokens: lattice.sum(s.tokens),
    agents: Object.keys(s.beats).length,
  }),
});
