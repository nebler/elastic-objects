/** Prints a digest of a few runs. The patched runtime with all knobs off must print what the unpatched one prints. */
import { createHash } from "node:crypto";
import { ElasticSystem } from "@bench/elastic.js";
import { drive } from "@bench/drive.js";
import { build } from "@bench/workload.js";
import { TUNED, near } from "@bench/systems.js";
for (const config of [TUNED, {}])
  for (const [fill, seconds] of [[0.7, 30], [1.3, 30]] as const) {
    const sys = new ElasticSystem(7, { ...near, config });
    const { attempts, metrics } = await drive(sys, build({ seed: 7, seconds, rate: 50, fill, trace: "burstgpt" }), { log: true });
    console.log(createHash("sha256").update(JSON.stringify([attempts, metrics])).digest("hex").slice(0, 16), attempts.length);
  }
