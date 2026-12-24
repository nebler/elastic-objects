/** Small objects used by the tests, written for the engine directly: the tests need `seq`. */
import { defineCore, lattice } from "../src/core/define.js";

/** A register whose exclusive ops are checked for linearizability. */
export interface Reg {
  v: number;
  seq: number;
  /** A G-counter of merge-class "likes", to mix merges in. */
  likes: Record<string, number>;
}

export const Register = defineCore<Reg>({
  name: "Register",
  state: () => ({ v: 0, seq: 0, likes: {} }),
  join(a, b) {
    if (b.seq > a.seq) [a.v, a.seq] = [b.v, b.seq];
    lattice.maxMap(a.likes, b.likes);
    return a;
  },
  read: { get: (s) => s.v, likes: (s) => lattice.sum(s.likes) },
  merge: { like: (s, _a, ctx) => ({ v: 0, seq: 0, likes: { [ctx.replica]: (s.likes[ctx.replica] ?? 0) + 1 } }) },
  exclusive: {
    incr: (s, _a, ctx) => ({ result: s.v + 1, delta: { v: s.v + 1, seq: ctx.seq, likes: {} } }),
    cas: (s, { expect, next }: { expect: number; next: number }, ctx) =>
      s.v === expect
        ? { result: true, delta: { v: next, seq: ctx.seq, likes: {} } }
        : { result: false },
  },
});

/** Replays exclusive ops in seq order and checks results and real-time order. */
export function checkLinearizable(
  history: { op: string; args: any; result: unknown; seq: number; start: number; end: number }[],
): string | null {
  const byseq = [...history].sort((a, b) => a.seq - b.seq);
  for (let i = 1; i < byseq.length; i++) if (byseq[i]!.seq === byseq[i - 1]!.seq) return `duplicate seq ${byseq[i]!.seq}`;
  let v = 0;
  for (const h of byseq) {
    let expected: unknown;
    if (h.op === "incr") expected = ++v;
    else if (h.op === "cas") {
      expected = v === h.args.expect;
      if (expected) v = h.args.next;
    }
    if (JSON.stringify(expected) !== JSON.stringify(h.result)) {
      return `op seq=${h.seq} ${h.op} returned ${JSON.stringify(h.result)}, sequential replay gives ${JSON.stringify(expected)}`;
    }
  }
  // Real-time: if A finished before B started, A must be ordered first.
  const byEnd = [...history].sort((a, b) => a.end - b.end);
  let maxSeqDone = -Infinity;
  let j = 0;
  for (const b of [...history].sort((x, y) => x.start - y.start)) {
    while (j < byEnd.length && byEnd[j]!.end < b.start) maxSeqDone = Math.max(maxSeqDone, byEnd[j++]!.seq);
    if (b.seq < maxSeqDone) return `op seq=${b.seq} started after an op with seq=${maxSeqDone} finished`;
  }
  return null;
}
