import { describe, expect, it } from "vitest";
import { decide, type PolicyInput } from "../src/core/policy.js";
import { DEFAULT_CONFIG } from "../src/core/node.js";
import { Latency } from "../src/core/regions.js";

const lat = new Latency();
const base: PolicyInput = {
  now: 100_000,
  regions: lat.regions,
  copies: [],
  demand: {},
  exclusiveDemand: {},
  leaderRegion: "us-east",
  lastLeaderMoveAt: 0,
  lowSince: {},
};

describe("policy", () => {
  it("spawns a copy where clients are, credited by origin region", () => {
    const d = decide({ ...base, demand: { asia: 50, eu: 3 } }, DEFAULT_CONFIG, lat);
    expect(d.spawn).toEqual(["asia"]);
  });

  it("does not move the leader toward reads", () => {
    const d = decide({ ...base, demand: { sa: 5000 }, exclusiveDemand: { "us-east": 10 } }, DEFAULT_CONFIG, lat);
    expect(d.moveLeaderTo).toBeUndefined();
  });

  it("moves the leader toward exclusive ops, with a cooldown", () => {
    const input = { ...base, exclusiveDemand: { eu: 100, "us-east": 10 } };
    expect(decide(input, DEFAULT_CONFIG, lat).moveLeaderTo).toBe("eu");
    expect(decide({ ...input, lastLeaderMoveAt: input.now - 1000 }, DEFAULT_CONFIG, lat).moveLeaderTo).toBeUndefined();
  });

  it("scales a region by utilization and retires quiet regions", () => {
    const copies = [{ name: "c1", region: "eu", util: 0.9 }];
    expect(decide({ ...base, copies, demand: { eu: 900 } }, DEFAULT_CONFIG, lat).spawn).toEqual(["eu"]);
    const two = [...copies, { name: "c2", region: "eu", util: 0.05 }].map((c) => ({ ...c, util: 0.05 }));
    expect(decide({ ...base, copies: two, demand: { eu: 40 } }, DEFAULT_CONFIG, lat).retire).toEqual(["c2"]);
    const quiet = decide({ ...base, copies: two, demand: { eu: 1 }, lowSince: { eu: 0 } }, DEFAULT_CONFIG, lat);
    expect(quiet.retire).toEqual(["c1", "c2"]);
  });
});
