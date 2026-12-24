import { describe, expect, it } from "vitest";
import { TicketSale } from "../../runtime/examples/ticket-sale.js";
import { defineElastic, lattice } from "../../runtime/src/core/define.js";
import { SwarmBoard } from "../agent-swarm/swarm-board.js";
import { checkJoin, classify } from "./classify.js";
import { swarmArgs, swarmParams, ticketArgs, ticketParams } from "./generators.js";

const verdicts = (r: ReturnType<typeof classify>) => Object.fromEntries(r.ops.map((o) => [o.op, o.suggested]));

describe("the example objects", () => {
  it.each([[TicketSale, ticketParams, ticketArgs], [SwarmBoard, swarmParams, swarmArgs]] as const)("joins obey the laws and no method is under-classified", (def, params, gen) => {
    for (let seed = 1; seed <= 5; seed++) {
      const r = classify(def, params, gen, { seed });
      expect(r.join.failures).toEqual([]);
      for (const o of r.ops) {
        expect(o.mutatesState, o.op).toBe(false);
        expect(o.suggested, o.op).toBe(o.declared === "exclusive" ? "coordinate" : o.declared);
      }
    }
  });

  it("knows which merges a client may retry", () => {
    const safe = (r: ReturnType<typeof classify>, op: string) => r.ops.find((o) => o.op === op)!.retrySafe;
    expect(safe(classify(TicketSale, ticketParams, ticketArgs), "join")).toBe(false); // counts calls
    expect(safe(classify(SwarmBoard, swarmParams, swarmArgs), "report")).toBe(true); // running total
  });
});

describe("common mistakes are caught", () => {
  const laws = (r: ReturnType<typeof checkJoin>) => r.failures.map((f) => f.law);
  it("a join that adds", () => {
    expect(laws(checkJoin((a: { n: number }, b: { n: number }) => ({ n: a.n + b.n }), [{ n: 0 }, { n: 1 }, { n: 2 }]))).toContain("idempotent");
  });
  it("last-writer-wins without a tie-break", () => {
    type R = { at: number; v: string };
    const states = [{ at: 1, v: "x" }, { at: 1, v: "y" }, { at: 2, v: "z" }];
    expect(laws(checkJoin((a: R, b: R) => (b.at > a.at ? b : a), states))).toContain("commutative");
  });
  it("a join that keeps a reference into `from`", () => {
    type M = Record<string, Record<string, number>>;
    const join = (a: M, b: M) => {
      for (const k in b) a[k] = a[k] ? lattice.maxMap(a[k]!, b[k]!) : b[k]!;
      return a;
    };
    expect(laws(checkJoin(join, [{}, { k: { p: 1 } }, { k: { q: 2 } }]))).toContain("aliases-from");
  });
  it("a merge that shares one counter slot, and a claim declared as a merge", () => {
    const Bad = defineElastic<{ n: number; owner: Record<string, string> }>({
      name: "Bad",
      state: () => ({ n: 0, owner: {} }),
      join: (a, b) => {
        a.n = Math.max(a.n, b.n);
        for (const k in b.owner) if (!a.owner[k] || b.owner[k]! < a.owner[k]!) a.owner[k] = b.owner[k]!;
        return a;
      },
      merge: {
        bump: (s) => ({ n: s.n + 1, owner: {} }), // every replica writes the same slot
        claim: (s, { t, who }: { t: string; who: string }) => ({ n: 0, owner: s.owner[t] ? {} : { [t]: who } }),
      },
    });
    const r = classify(Bad, {}, { bump: () => ({}), claim: (x) => ({ t: "t", who: `w${Math.floor(x() * 3)}` }) });
    expect(r.join.ok).toBe(true); // the laws alone do not catch this
    expect(verdicts(r)).toEqual({ bump: "coordinate", claim: "coordinate" });
  });
});
