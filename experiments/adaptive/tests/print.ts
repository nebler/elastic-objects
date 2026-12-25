/** Used by same.mjs: today's policies on a few loads, every number in full. */
import { build } from "../../allowance-bench/src/workload.js";
import { REGIONS, drive } from "../src/drive.js";
import { SYSTEMS } from "../src/systems.js";

for (const system of ["E", "E*", "E*slow"])
  for (const [rate, seconds] of [[1, 120], [30, 60], [600, 10]] as const)
    for (const seed of [1, 2]) {
      const { m } = await drive(SYSTEMS[system]!(seed), build({ seed, seconds, rate, fill: 0.9, weights: Object.fromEntries(REGIONS.map((r) => [r, 1])) } as any));
      console.log(JSON.stringify({ system, rate, seed, m }));
    }
