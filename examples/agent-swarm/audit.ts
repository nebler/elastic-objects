import type { Board } from "./swarm-board.js";

export interface SwarmAudit {
  state: Board;
  quantities: { [name: string]: { pool: number; shares: Record<string, number>; minted: number; spent: number } };
}

/** Check the board's own books after a run has gone quiet. */
export function auditBoard({ state: s, quantities }: SwarmAudit) {
  const { pool, shares, minted, spent } = quantities.budget!;
  const left = pool + Object.values(shares).reduce((x, y) => x + y, 0);
  const books = {
    /** Every cent is in the pool, in a share, or reserved. */
    conserved: left + spent === minted,
    /** What the methods wrote down agrees with where the cents are. */
    stateAgrees: s.budget.value() === left,
    withinBudget: left <= s.budgetCents.value(),
    doneMatchesTasks: [...s.tasks.entries()].filter(([, t]) => t.status === "done").length === s.done.value(),
  };
  return { ...books, netReservedCents: s.budgetCents.value() - left, ok: Object.values(books).every(Boolean) };
}
