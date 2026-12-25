import { describe, expect, it } from "vitest";
import { type EventKind, RULES, type RuleName, run } from "../src/agents.js";
import { firstTwice, siblingsFinish } from "../src/small.js";
import type { Mode } from "../src/world.js";

const SEEDS = Number(process.env.SEEDS ?? 2);
const small = { agents: 12, tasks: 36, events: 6 };
const one = (mode: Mode, rules: RuleName, event: EventKind, seed: number) => run({ mode, rules: RULES[rules], event, seed, ...small });
const HARM: EventKind[] = ["fork", "rollback", "restore twice", "kill"];

describe("the damage", () => {
  it("without events nothing goes wrong, whatever the keys, also with lost messages and crashes", async () => {
    for (const mode of ["plain", "elastic"] as const) for (const rules of ["step keys", "pass"] as const) {
      const c = await one(mode, rules, "none", 1);
      expect(c).toMatchObject({ doneTwice: 0, neverDone: 0, unheard: 0, repeatedCents: 0, overdrawnCents: 0, strandedCents: 0, contractBroken: 0, boardBroken: 0 });
    }
  });

  it("the runtime keeps its contract while the agents come to harm", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) for (const event of HARM) for (const rules of ["step keys", "fresh keys"] as const) {
      expect(await one("elastic", rules, event, seed)).toMatchObject({ contractBroken: 0, boardBroken: 0, neverDone: 0 });
    }
  });

  it("forked agents do finish tasks twice and use money twice", async () => {
    const c = await one("elastic", "fresh keys", "fork", 1);
    expect(c.doneTwice).toBeGreaterThan(0);
    expect(c.overdrawnCents).toBeGreaterThan(0);
  });

  it("the same seed gives the same run", async () => {
    const [a, b] = [await one("elastic", "step keys", "restore twice", 3), await one("elastic", "step keys", "restore twice", 3)];
    expect({ ...a, truth: 0, audit: 0 }).toEqual({ ...b, truth: 0, audit: 0 });
  });

  it("the board tells both copies that the task is theirs", async () => expect(await siblingsFinish()).toEqual([true, true]));

  it("a restored agent that says `first: true` again runs its call twice; without it, once", async () => {
    expect(await firstTwice(true)).toMatchObject({ answers: [12, 12], centsTaken: 24 });
    expect(await firstTwice(false)).toMatchObject({ answers: [12, 12], centsTaken: 12 });
  });
});
