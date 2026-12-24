/** `npm run exp -- a2 a4` or `npm run all`. */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const mods: Record<string, () => Promise<{ run(): Promise<void> }>> = {
  a1: () => import("./a1-mix.js"),
  a2: () => import("./a2-escrow.js"),
  a3: () => import("./a3-invariants.js"),
  a4: () => import("./a4-faults.js"),
  a5: () => import("./a5-cost.js"),
  a6: () => import("./a6-staleness.js"),
  a7: () => import("./a7-thrash.js"),
};
/** Which runtime was measured: a hash over runtime/src. */
const rt = process.env.RUNTIME ?? fileURLToPath(new URL("../../../runtime", import.meta.url));
const h = createHash("sha256");
for (const f of (readdirSync(`${rt}/src`, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).sort()) h.update(f).update(readFileSync(`${rt}/src/${f}`));
const sha = h.digest("hex").slice(0, 12);

const want = process.argv.slice(2);
for (const k of want.includes("all") || !want.length ? Object.keys(mods) : want) {
  const t = Date.now();
  console.log(`\n## ${k} (${new Date().toISOString()}, runtime/src sha256 ${sha})`);
  await (await mods[k]!()).run();
  console.error(`${k} took ${((Date.now() - t) / 1000).toFixed(0)} s`);
}
