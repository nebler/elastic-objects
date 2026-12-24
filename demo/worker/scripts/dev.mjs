// Starts `wrangler dev` on :8787, serving the dashboard build if it exists.
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "../../dashboard/dist");
const args = ["wrangler", "dev", "--port", process.env.PORT ?? "8787", ...process.argv.slice(2)];
if (existsSync(dist) && !process.env.NO_ASSETS) args.push("--assets", dist);
else console.log("(no demo/dashboard/dist yet: serving the API only)");
// Keep wrangler's logs and telemetry out of the home directory.
const env = { WRANGLER_LOG_PATH: join(here, "../.wrangler/logs"), WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", ...process.env };
spawn("npx", args, { stdio: "inherit", cwd: join(here, ".."), env }).on("exit", (c) => process.exit(c ?? 0));
