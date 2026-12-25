import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ALL, MAIN, makeCloud } from "./cloud.mjs";

/** An account in memory that answers like wrangler 4.177. */
function fake({ exists = [], failDeployOf, stuck = [] } = {}) {
  const account = new Set(exists);
  const log = [];
  const wrangler = (args, { allowFail } = {}) => {
    log.push(args);
    const env = args[args.indexOf("--env") + 1];
    const name = args[0] === "delete" ? args[1] : args[0] === "deployments" ? args[3] : args.includes("--env") ? `eo-lab-gen-${env}` : MAIN;
    const no = (text) => { if (!allowFail) throw new Error(text); return { ok: false, text }; };
    if (args[0] === "deploy") {
      if (name === failDeployOf) return no("no such plan");
      account.add(name);
      return { ok: true, text: `Uploaded\n  https://${name}.someone.workers.dev\n` };
    }
    if (!account.has(name)) return no("This Worker does not exist on your account. [code: 10007]");
    if (args[0] === "delete") { if (stuck.includes(name)) return no("server error"); account.delete(name); }
    return { ok: true, text: "" };
  };
  const stateDir = join(mkdtempSync(join(tmpdir(), "eo-cloud-")), "state");
  return { account, log, stateDir, cloud: makeCloud({ wrangler, stateDir, waitHealthy: async () => {} }) };
}

test("deploys the lab first, then the generators, and teardown removes all of it in the other order", async () => {
  const f = fake({ exists: ["someone-elses"] });
  const s = await f.cloud.deployAll();
  assert.deepEqual([...f.account].sort(), [...ALL, "someone-elses"].sort());
  assert.equal(s.made[0], MAIN);
  assert.equal(Object.keys(s.urls).length, 6);
  assert.deepEqual(readdirSync(f.stateDir), ["deployed.json"], "the secrets file is gone");
  f.cloud.teardown();
  assert.deepEqual([...f.account], ["someone-elses"]);
  const deletes = f.log.filter((a) => a[0] === "delete");
  assert.equal(deletes.at(-1)[1], MAIN);
  assert.ok(deletes.every((a) => a.includes("--force")));
  assert.ok(!existsSync(f.stateDir));
  rmSync(join(f.stateDir, ".."), { recursive: true });
});
test("a Worker of the same name that we did not make is never touched", async () => {
  const f = fake({ exists: ["eo-lab-gen-eu"] });
  await assert.rejects(f.cloud.deployAll(), /did not make it/);
  f.cloud.teardown();
  assert.deepEqual([...f.account], ["eo-lab-gen-eu"]);
  assert.ok(!f.log.some((a) => a[0] === "deploy" || a[0] === "delete"));
});
test("a deploy that fails half-way is torn down", async () => {
  const f = fake({ failDeployOf: "eo-lab-gen-asia" });
  await assert.rejects(f.cloud.deployAll(), /no such plan/);
  f.cloud.teardown();
  assert.equal(f.account.size, 0);
});
test("teardown says so if something is left, and can be repeated", async () => {
  const stuck = ["eo-lab"];
  const f = fake({ stuck });
  await f.cloud.deployAll();
  assert.throws(() => f.cloud.teardown(), /Still there: eo-lab/);
  stuck.length = 0;
  f.cloud.teardown();
  assert.equal(f.account.size, 0);
  assert.ok(!JSON.stringify(f.log).includes(JSON.parse('"token"')), "no token on a command line");
});
test("there is no flag that approves a deployment", () => {
  const src = readFileSync(new URL("../run.mjs", import.meta.url), "utf8");
  assert.ok(!src.includes("--approve") && /isTTY/.test(src));
});
