/** Bundles a script with `Superseded` saying `ran: "unknown"`: node src/with-fix.mjs src/replay.ts tmp/fixed/replay.mjs */
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const [entry, outfile] = process.argv.slice(2);
const from = '`${by.name} has taken over`)';
await build({ entryPoints: [entry], outfile, bundle: true, platform: "node", format: "esm", logLevel: "error", plugins: [{ name: "fix", setup: (b) => b.onLoad({ filter: /core\/quorum\.ts$/ }, ({ path }) => {
  const text = readFileSync(path, "utf8");
  if (text.split(from).length !== 2) throw new Error("the fix does not apply");
  return { loader: "ts", contents: text.replace(from, '`${by.name} has taken over`, "unknown")') };
}) }] });
