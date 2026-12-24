/** Argument generators for the two example objects. Pools are small on purpose, so calls collide. */
import type { ArgGen } from "./classify.js";

const agent = (r: () => number) => `a${Math.floor(r() * 3)}`;
const task = (r: () => number) => `t${Math.floor(r() * 4)}`;
const hold = (r: () => number) => ({ agent: agent(r), taskId: task(r), fence: 1 + Math.floor(r() * 4), refundCents: Math.floor(r() * 5) });

export const swarmParams = { budgetCents: 1000, tasks: ["t0", "t1", "t2", "t3"].map((id) => ({ id, area: "core" })) };
export const swarmArgs: ArgGen = {
  status: () => ({}),
  open: (r) => ({ limit: 3, offset: Math.floor(r() * 4) }),
  findings: () => ({ area: "core" }),
  leaderboard: () => ({ top: 3 }),
  report: (r) => ({ agent: agent(r), tokens: Math.floor(r() * 100) }),
  finding: (r) => ({ agent: agent(r), area: "core", key: `f${Math.floor(r() * 3)}` }),
  reserve: (r) => ({ cents: 1 + Math.floor(r() * 5) }),
  claim: (r) => ({ agent: agent(r), taskId: task(r) }),
  claimNext: (r) => ({ agent: agent(r) }),
  complete: hold,
  release: hold,
};

export const ticketParams = { tickets: 100 };
export const ticketArgs: ArgGen = {
  stock: () => ({}),
  join: (r) => ({ userId: `u${Math.floor(r() * 3)}` }),
  buy: (r) => ({ userId: `u${Math.floor(r() * 3)}` }),
  addTickets: (r) => ({ n: 1 + Math.floor(r() * 3) }),
};
