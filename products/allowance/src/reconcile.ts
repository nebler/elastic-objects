/** Do the receipts explain where every unit went? Runs over exported entries, or over a snapshot of the object. */
import type { ObjectAudit } from "../../../runtime/src/index.js";
import { Allowance, type Books, type Entry, type Hold } from "./allowance.js";

export interface AuditResult {
  ok: boolean;
  problems: string[];
  free: number;
  held: number;
  books: Books;
}

/** `exported`: entries that were already forgotten by the object. The newest version of an entry counts. */
export function reconcile(a: ObjectAudit<(typeof Allowance)["state"]>, exported: Entry[] = []): AuditResult {
  const problems: string[] = [...a.problems, ...a.missing.map((m) => `${m} did not answer`)];
  const same = (what: string, x: number, y: number) => void (x !== y && problems.push(`${what}: ${x} is not ${y}`));
  const s = a.state;
  const books = s.books.value();
  const byId = new Map<string, Entry>();
  for (const e of [...exported, ...[...s.entries.entries()].map(([, e]) => e as Entry)]) {
    const id = e.kind === "hold" ? e.id : `+${e.ref}`;
    if (!(byId.get(id)?.seq! >= e.seq)) byId.set(id, e);
  }
  const seqs = new Set<number>();
  const sum = { minted: 0, charged: 0, lapsed: 0, uncovered: 0 };
  for (const e of byId.values()) {
    for (const q of e.kind === "hold" && e.was ? [e.seq, e.was.seq] : [e.seq]) {
      if (seqs.has(q)) problems.push(`entry number ${q} appears twice`);
      seqs.add(q);
    }
    if (e.kind === "grant") sum.minted += e.amount;
    else {
      sum.charged += e.charge;
      sum.lapsed += e.lapsed;
      sum.uncovered += e.uncovered;
    }
  }
  same("numbered entries", seqs.size, books.seq);
  for (const k of ["minted", "charged", "lapsed", "uncovered"] as const) same(k, sum[k], books[k]);

  const open: Hold[] = [];
  for (const [, holds] of s.holds.entries()) for (const h of holds.value()) if (!byId.has(h.id)) open.push(h);
  const held = open.reduce((n, h) => n + h.amount, 0);
  const free = s.free.value();
  same("free + held + charged + lapsed", free + held + books.charged + books.lapsed, books.minted + books.debt);
  // The state's own number against where the runtime says the units are.
  const pool = a.quantities.free!;
  const shares = Object.values(pool.shares).reduce((x, y) => x + y, 0);
  same("free units in the runtime's books", pool.pool + shares + (pool.unissued ?? 0), free);
  return { ok: a.consistent && problems.length === 0, problems, free, held, books };
}
