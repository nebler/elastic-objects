/**
 * Every reachable state of the vault protocol for three vaults, a few ballots and
 * a few rows each. The simulator tries many schedules of the real code. This tries all
 * schedules of a small model of it.
 *
 * A message, once it can be sent, stays in the network for ever, so it can arrive
 * late, twice or never. Every ballot belongs to another candidate. Vaults have no volatile state,
 * so a crash is the same as a delay. Leases are left out: safety of writes must not need them.
 *
 * Checked in every state: if a majority ever had a leader's rows up to some
 * point, then every leader with a higher ballot starts with those rows.
 */
interface Cand {
  /** Rows it started from. Null: not elected yet. */
  base: string | null;
  /** Rows it has added. */
  added: number;
}
/** One vault, and what others know of it. */
interface Col {
  promised: number;
  /** Ballot and rows. */
  acc: number;
  rows: string;
  /** By ballot: the table that its promise showed, "ballot:rows", if the answer arrived. */
  heard: string[];
  /** By ballot: most rows it ever acknowledged to that leader, or -1. */
  acked: number[];
}
interface State {
  c: Cand[];
  v: Col[];
}
type Bug = "none" | "any-table" | "no-fence" | "one-is-enough";

const colKey = (v: Col) => `${v.promised}/${v.acc}/${v.rows}/${v.heard.join()}/${v.acked.join()}`;
// The three vaults are alike: keep one of each set of states that differ only in their order.
const key = (s: State) => `${s.v.map(colKey).sort().join("|")}#${s.c.map((c) => `${c.base ?? "-"},${c.added}`).join("|")}`;

function explore(ballots: number, rows: number, bug: Bug) {
  const need = bug === "one-is-enough" ? 1 : 2;
  const start: State = {
    c: Array.from({ length: ballots }, () => ({ base: null, added: 0 })),
    v: Array.from({ length: 3 }, () => ({ promised: 0, acc: 0, rows: "", heard: Array(ballots).fill("") as string[], acked: Array(ballots).fill(-1) as number[] })),
  };
  const seen = new Set<string>([key(start)]);
  let frontier: State[] = [start];
  const bad = (s: State): string | null => {
    for (let x = 0; x < ballots; x++) {
      const n = s.v.map((v) => v.acked[x]!).sort((a, b) => b - a)[need - 1]!;
      if (n < 0) continue;
      const committed = (s.c[x]!.base! + String(x + 1).repeat(rows)).slice(0, n);
      for (let j = x + 1; j < ballots; j++) {
        const { base } = s.c[j]!;
        if (base !== null && !base.startsWith(committed)) return `ballot ${x + 1} committed "${committed}", and ballot ${j + 1} started from "${base}"`;
      }
    }
    return null;
  };
  while (frontier.length) {
    const next: State[] = [];
    for (const s of frontier) {
      const why = bad(s);
      if (why) return { states: seen.size, why };
      const add = (t: State) => {
        const k = key(t);
        if (!seen.has(k)) seen.add(k), next.push(t);
      };
      const cand = (x: number, c: Cand) => add({ c: s.c.map((o, i) => (i === x ? c : o)), v: s.v });
      const vault = (i: number, v: Col) => add({ c: s.c, v: s.v.map((o, j) => (j === i ? v : o)) });
      s.c.forEach((c, x) => {
        const b = x + 1;
        if (c.base === null) {
          // Elected once a majority has promised: take the table with the highest ballot, then the longest.
          const tables = s.v.filter((v) => v.heard[x]).map((v) => ({ acc: Number(v.heard[x]!.split(":")[0]), rows: v.heard[x]!.split(":")[1]! }));
          tables.sort((p, r) => r.acc - p.acc || r.rows.length - p.rows.length);
          if (tables.length >= need) for (const pick of bug === "any-table" ? tables : [tables[0]!]) cand(x, { base: pick.rows, added: 0 });
        } else if (c.added < rows) cand(x, { base: c.base, added: c.added + 1 });
        s.v.forEach((v, i) => {
          // The request for a promise arrives, now or never, and so does the answer.
          if (b > v.promised) {
            vault(i, { ...v, promised: b });
            if (c.base === null) vault(i, { ...v, promised: b, heard: v.heard.map((h, j) => (j === x ? `${v.acc}:${v.rows}` : h)) });
          }
          if (c.base === null || (bug !== "no-fence" && b < v.promised)) return;
          // The whole table, as of any moment since the election. A single next row has the effect of a table one longer.
          for (let n = 0; n <= c.added; n++) {
            const all = c.base + String(b).repeat(n);
            if (v.acc === b && all.length <= v.rows.length) continue;
            vault(i, { ...v, promised: Math.max(b, v.promised), acc: b, rows: all, acked: v.acked.map((a, j) => (j === x ? Math.max(a, all.length) : a)) });
          }
        });
      });
    }
    frontier = next;
  }
  return { states: seen.size, why: null };
}

const runs: [number, number, Bug][] = [[2, 3, "none"], [3, 1, "none"], [3, 1, "any-table"], [3, 1, "no-fence"], [3, 1, "one-is-enough"]];
for (const [b, r, bug] of runs) {
  const t = Date.now();
  const { states, why } = explore(b, r, bug);
  console.log(`${b} ballots, ${r} row(s) each, bug: ${bug}: ${states} states, ${why ?? "no violation"} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
}
