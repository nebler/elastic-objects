import { describe, expect, it } from "vitest";
import { type EventKind, RULES, type RuleName, run } from "../src/agents.js";
import type { Mode } from "../src/world.js";

const SEEDS = Number(process.env.SEEDS ?? 2);
const small = { agents: 12, tasks: 36, events: 6 };
const one = (mode: Mode, rules: RuleName, event: EventKind, seed: number) => run({ mode, rules: RULES[rules], event, seed, ...small });
const HARM: EventKind[] = ["fork", "rollback", "restore twice", "kill"];

const mode: Mode = "elastic";

describe("the remedies, elastic object", () => {
  it("a copy that is told and starts with empty hands, or splits its pass, does nothing twice", async () => {
    for (const rules of ["empty hands", "pass"] as const) for (const event of HARM) for (let seed = 1; seed <= SEEDS; seed++) {
      const c = await one(mode, rules, event, seed);
      expect(c, `${mode} ${rules} ${event} ${seed}`).toMatchObject({ doneTwice: 0, neverDone: 0, sharedLeases: 0, overdrawnCents: 0, contractBroken: 0, boardBroken: 0 });
    }
  });
});
