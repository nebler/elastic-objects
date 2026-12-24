// CLI load generator.
//
//   bun run demo/load/cli.ts --scenario spike [--base http://localhost:8787] [--modes plain,elastic]
//                            [--scale 1] [--max-inflight 4096] [--json]
//   bun run demo/load/cli.ts --list

import { LoadRunner, makeScenarios, REGIONS, type Mode } from "./lib.ts";

const args = process.argv.slice(2);
const flag = (name: string, def?: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const has = (name: string) => args.includes(`--${name}`);

const scale = Number(flag("scale", "1"));
const scenarios = makeScenarios(scale);
if (has("list") || has("help")) {
  console.log("scenarios:");
  for (const s of Object.values(scenarios)) console.log(`  ${s.name.padEnd(8)} ${s.durationS}s  ${s.description}`);
  console.log("\nflags: --scenario <name> --base <url> --modes plain,elastic --scale <x> --max-inflight <n> --json");
  process.exit(0);
}

const sc = scenarios[flag("scenario", "spike")!];
if (!sc) {
  console.error(`unknown scenario; try --list`);
  process.exit(1);
}
const base = flag("base", "http://localhost:8787")!.replace(/\/$/, "");
const modes = flag("modes", "plain,elastic")!.split(",") as Mode[];
const asJson = has("json");

const runner = new LoadRunner({ baseUrl: base, modes, maxInflight: Number(flag("max-inflight", "4096")) });
await runner.start(sc);
console.error(`${sc.name}: ${sc.description}  (${base}, modes ${modes.join(",")}, scale ${scale})`);

const pad = (s: string | number, n: number) => String(s).padStart(n);
if (!asJson)
  console.log(
    `${pad("t", 5)} ${pad("rate", 6)} | ` +
      modes.map((m) => `${m.padEnd(7)} ${pad("ok/s", 6)} ${pad("err/s", 6)} ${pad("err%", 5)} ${pad("p50", 6)} ${pad("p99", 6)} ${pad("infl", 5)}`).join(" | ") +
      " | top region",
  );

const iv = setInterval(() => {
  const st = runner.status();
  if (asJson) console.log(JSON.stringify(st));
  else {
    const w = st.frame?.weights;
    const top = w ? REGIONS.reduce((a, b) => (w[a] > w[b] ? a : b)) : "-";
    console.log(
      `${pad(st.elapsedS.toFixed(0), 5)} ${pad(Math.round(st.frame?.rate ?? 0), 6)} | ` +
        modes
          .map((m) => {
            const s = st.modes[m]!;
            return `${"".padEnd(7)} ${pad(Math.round(s.okPerSec), 6)} ${pad(Math.round(s.errPerSec), 6)} ${pad((s.errorRate * 100).toFixed(1), 5)} ${pad(s.p50Ms.toFixed(0), 6)} ${pad(s.p99Ms.toFixed(0), 6)} ${pad(s.inflight, 5)}`;
          })
          .join(" | ") +
        ` | ${top}`,
    );
  }
  if (!runner.running) {
    clearInterval(iv);
    const st2 = runner.status();
    console.error(`\n${sc.name} ${st2.finishedReason}`);
    for (const m of modes) {
      const t = st2.modes[m]!.totals;
      console.error(`  ${m.padEnd(8)} ok ${t.ok}  err ${t.err}  bought ${t.bought}  sold_out answers ${t.soldOut}`);
    }
    setTimeout(() => process.exit(0), 200);
  }
}, 1000);

process.on("SIGINT", () => {
  runner.stop("interrupted");
});
