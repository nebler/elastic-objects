import { lattice } from "../../runtime/src/core/define.js";
import type { Board } from "./swarm-board.js";

/** Check the board's own books after a run has gone quiet. */
export function auditBoard(a: { state: Board; pool: number; shares: Record<string, number>; minted: number }) {
  const s = a.state;
  const reserved = lattice.sum(s.reserved);
  const doneSlots = Object.values(s.slots).filter((x) => x.status === "done").length;
  const books = {
    /** Every cent is in the pool, in a share, or reserved. */
    conserved: a.pool + lattice.sum(a.shares) + reserved === a.minted,
    /** Only refunds were minted on top of the budget. */
    mintedOnlyRefunds: a.minted === s.budget + s.refunded,
    withinBudget: reserved - s.refunded <= s.budget,
    doneMatchesSlots: doneSlots === s.done,
  };
  return { ...books, netReservedCents: reserved - s.refunded, ok: Object.values(books).every(Boolean) };
}
