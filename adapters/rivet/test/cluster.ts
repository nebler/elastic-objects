/**
 * A local "world": one Rivet engine (the bundled Rust binary) and one OS
 * process per region, each serving its own node pool. Everything binds to
 * 127.0.0.1 and writes to a temporary directory. Ports: BASE (gateway),
 * BASE+1 (engine peer API), BASE+2 (metrics).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getEnginePath } from "@rivetkit/engine-cli";
import { createClient } from "rivetkit/client";
import { ACTOR, defaultPlacement } from "../src/rivet.js";
import { REGIONS } from "./options.js";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startCluster(base: number, engineEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "elastic-rivet-"));
  const endpoint = `http://127.0.0.1:${base}`;
  /** The newest process of each region, and every process ever started. */
  const procs = new Map<string, ChildProcess>();
  const all: ChildProcess[] = [];
  const logs = new Map<string, string>();

  // RivetKit can spawn this engine itself, but then it also takes port BASE+10
  // and dies with the process that spawned it.
  const config = join(dir, "config.json");
  mkdirSync(join(dir, "log"));
  writeFileSync(
    config,
    JSON.stringify({
      topology: {
        datacenter_label: 1,
        datacenters: {
          default: { datacenter_label: 1, is_leader: true, peer_url: `http://127.0.0.1:${base + 1}`, public_url: endpoint },
        },
      },
    }),
  );
  const engineLog = join(dir, "engine.log");
  const out = openSync(engineLog, "w");
  const engine = spawn(getEnginePath(), ["--config", config], {
    stdio: ["ignore", out, out],
    env: {
      ...process.env,
      RIVET__AUTH__ADMIN_TOKEN: "default",
      RIVET__GUARD__HOST: "127.0.0.1",
      RIVET__GUARD__PORT: String(base),
      RIVET__API_PEER__HOST: "127.0.0.1",
      RIVET__API_PEER__PORT: String(base + 1),
      RIVET__METRICS__HOST: "127.0.0.1",
      RIVET__METRICS__PORT: String(base + 2),
      RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH: join(dir, "objects"),
      RIVET__STORAGE__LOG_DIRECTORY: join(dir, "log"),
      RIVET__STORAGE__AUTO_PROVISION_PARTITIONS: "true",
      RIVET__STORAGE__BALANCING__ENABLED: "false",
      RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: "0",
      ...engineEnv,
    },
  });
  closeSync(out);

  const startRegion = (region: string) => {
    const p = spawn(process.execPath, ["--import", "tsx", join(here, "region.ts")], {
      cwd: join(here, ".."),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        REGION: region,
        RIVET_LOG_LEVEL: "warn",
        ENGINE: endpoint,
      },
    });
    const log = (d: Buffer) => logs.set(region, ((logs.get(region) ?? "") + d).slice(-20_000));
    p.stdout!.on("data", log);
    p.stderr!.on("data", log);
    procs.set(region, p);
    all.push(p);
    return p;
  };

  let client: any;
  const stop = async () => {
    await client?.dispose?.();
    const end = async (p: ChildProcess) => {
      if (p.exitCode !== null || p.signalCode !== null) return;
      const gone = new Promise((r) => p.once("exit", r));
      p.kill("SIGCONT"); // a paused process cannot handle SIGTERM
      p.kill("SIGTERM");
      await Promise.race([gone, sleep(6000)]);
      if (p.exitCode === null && p.signalCode === null) (p.kill("SIGKILL"), await gone);
    };
    await Promise.all(all.map(end));
    await end(engine);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };

  for (let i = 0; ; i++) {
    if (await fetch(`${endpoint}/health`).then((r) => r.ok, () => false)) break;
    if (i > 120 || engine.exitCode !== null) {
      const tail = readFileSync(engineLog, "utf8").slice(-3000);
      await stop();
      throw new Error(`engine did not start:\n${tail}`);
    }
    await sleep(250);
  }
  client = createClient({ endpoint });
  /** Wait until every region's pool can host an actor. */
  const ready = async (region: string) => {
    for (let i = 0; ; i++) {
      try {
        return (await client[ACTOR].getOrCreate(["TicketSale", "0", "copy", region, "probe"], {
          ...defaultPlacement(region),
          signal: AbortSignal.timeout(3000),
        }).whereami()) as { pid: number };
      } catch (e) {
        if (i > 60) throw new Error(`${region} never came up: ${e}\n${logs.get(region)}`);
        await sleep(250);
      }
    }
  };

  for (const r of REGIONS) startRegion(r);
  const pids: Record<string, number> = {};
  try {
    await Promise.all(REGIONS.map(async (r) => (pids[r] = (await ready(r)).pid)));
  } catch (e) {
    await stop();
    throw e;
  }

  return {
    client,
    pids,
    procs,
    logs,
    startRegion,
    ready,
    stop,
  };
}
export type Cluster = Awaited<ReturnType<typeof startCluster>>;
