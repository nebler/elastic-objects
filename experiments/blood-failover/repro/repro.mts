/**
 * Two counterexamples of the model, on the real patched core in its simulator.
 * Needs `experiments/failover/build` (there: `npm ci && npm run setup`).
 * Run: ../failover/node_modules/.bin/tsx repro/repro.mts
 */
import { World, failover, finalState } from "../../failover/src/world.js";

/**
 * `SimWorld` tells the callers of a failed node only that it crashed. The Durable Object
 * host calls `ctx.abort(e.message)` (`do.ts`, `fatal`), so there the callers see the message.
 */
class HostLike extends World {
  override crash(name: string, downMs?: number) {
    const why = (this as any).nodes.get(name)?.journal?.failure as Error | undefined;
    if (why) for (const reject of (this as any).lives.get(name).kill) reject(new Error(why.message));
    super.crash(name, downMs);
  }
}

async function saysNo(World_: typeof World) {
  let [broken, landed] = [false, false];
  const w: World = new World_({
    seed: 1,
    config: { retireAfterMs: 1e9, failover: failover() },
    // One message of the old leader, the one with the row, reaches the vault in us-west, and its reply is
    // lost. Then the old leader is cut off from all vaults. The vault in us-east is away.
    fault: (m: { from: string; to: string; method: string; args: unknown }) => {
      if (!broken) return null;
      if (m.to.endsWith("/vault/us-east")) return "request";
      if (!m.to.includes("/vault/") || !JSON.stringify(m.args).includes("/leader/us-east/0")) return null;
      if (m.to.endsWith("/us-west") && !landed && JSON.stringify(m.args).includes("j/log")) return (landed = true), "reply";
      return "request";
    },
  } as any);
  await w.run(async () => {
    await w.client.create({ units: 10 });
    await w.clock.sleep(500);
    broken = true;
    const call = w.call("us-east", "bump", "once");
    await w.clock.sleep(4500);
    broken = false;
    const first = await call;
    const told = first.ok ? "ok" : `ran: "${first.ran}", retryable: ${first.retryable}`;
    // What `ran: "no"` allows: the same call again, without a key.
    if (!first.ok && first.ran === "no") await w.call("us-east", "bump", "once");
    await w.clock.sleep(5000);
    const now = w.leader().name;
    const { n, bumps } = finalState((await w.client.audit())!.state);
    console.log(`  new leader ${now}; the caller was told ${told}; the call is in the state ${bumps.filter((b) => b.id === "once").length} time(s), n = ${n}`);
  });
}

async function ghost() {
  for (const cutDirectoryToo of [false, true]) {
    const w = new World({ seed: 3, config: { retireAfterMs: 1e9, failover: failover({ vaults: ["eu", "us-west", "asia"] }) } });
    await w.run(async () => {
      await w.client.create({ units: 10 });
      await w.leader().handoff("eu");
      await w.clock.sleep(1500);
      const old = w.leader().name;
      w.cut.add("eu");
      const r = await w.client.destroy();
      const t0 = w.clock.now();
      if (cutDirectoryToo) w.cut.add("us-east");
      const user = w.fresh("sa");
      let [acked, last, by] = [0, 0, ""];
      while (w.clock.now() - t0 < 20_000) {
        const out = await user.call("sa", "bump", { id: `late${w.clock.now()}` }, { timeoutMs: 1500 });
        if (out.ok) acked++, (last = w.clock.now() - t0), (by = w.leaders().map((l) => l.name).join());
        await w.clock.sleep(50);
      }
      console.log(`  leader was ${old}; destroy returned ${JSON.stringify(r)}; ${acked} calls acknowledged after that, the last ${last.toFixed(0)} ms later, by ${by || "nobody"}`);
    });
  }
}

console.log("1. A write that fails because somebody else leads");
console.log(" SimWorld as it is:");
await saysNo(World);
console.log(" with the error that the Durable Object host passes on:");
await saysNo(HostLike);
console.log("2. destroy while the leader is cut off (first: directory reachable, then: its region is cut off as well)");
await ghost();
