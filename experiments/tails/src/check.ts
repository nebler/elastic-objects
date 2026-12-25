/** The benchmark's own cases, without the tracer: does the pinned runtime still give the published numbers? */
import { ElasticSystem } from "@bench/elastic.js";
import { drive } from "@bench/drive.js";
import { build } from "@bench/workload.js";
import { TUNED, near } from "@bench/systems.js";
import { tagged, Tracer } from "./trace.js";
for (const [name, spec, warmMs, seeds, config] of [
  ["exhaustion E*", { seconds: 60, rate: 50, fill: 0.7 }, 0, 3, TUNED],
  ["bursty E*", { seconds: 75, rate: 50, fill: 1.3, trace: "burstgpt" }, 15000, 5, TUNED],
  ["money E", { seconds: 75, rate: 50, fill: 1.3 }, 15000, 5, {}],
] as const)
  for (const mode of ["plain", "traced"]) {
    const p = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const sys = new ElasticSystem(seed, { ...near, config, ...(mode === "traced" && { dialect: tagged }) });
      const t = mode === "traced" ? new Tracer().install() : null;
      t?.watch(sys);
      p.push((await drive(sys, build({ ...(spec as any), seed }), { warmMs })).metrics.p99);
      t?.finish(() => []);
    }
    console.log(name, mode, p.map((x) => x.toFixed(1)).join(" "));
  }
