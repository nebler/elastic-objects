/**
 * Creates and deletes the lab's Workers. `wrangler(args)` is passed in: run.mjs
 * passes the real one, cloud.test.mjs a fake, so this can be tested without an account.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { REGIONS } from "./stages.mjs";

export const MAIN = "eo-lab";
export const GENS = Object.fromEntries(REGIONS.map((r) => [r, `eo-lab-gen-${r}`]));
export const ALL = [...Object.values(GENS), MAIN]; // teardown order: the generators bind to the lab's classes
const ABSENT = /does not exist|not found|10007|10090/i;
export const deployArgs = (name, build) => {
  const region = Object.keys(GENS).find((r) => GENS[r] === name);
  return ["deploy", ...(region ? ["-c", "gen.jsonc", "--env", region] : ["-c", "wrangler.jsonc"]), "--var", `BUILD:${build}`];
};

export async function healthy(url, build, seconds) {
  for (let i = 0; ; i++) {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) }).then((x) => x.json(), () => null);
    if (r?.ok && (!build || r.build === build)) return;
    if (i >= seconds) throw new Error(`a Worker did not answer with build ${build} within ${seconds} s`);
    await sleep(1000);
  }
}

export function makeCloud({ wrangler, stateDir, waitHealthy = healthy }) {
  const stateFile = join(stateDir, "deployed.json");
  const state = () => (existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : null);
  function save(s) {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(stateFile, JSON.stringify(s, null, 2), { mode: 0o600 });
  }

  function deployOne(name, build, secrets) {
    const { text } = wrangler([...deployArgs(name, build), ...(secrets ? ["--secrets-file", secrets] : [])], { quiet: true });
    const url = /https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/.exec(text)?.[0];
    if (!url) throw new Error(`${name} was deployed, but wrangler printed no workers.dev address. Is a workers.dev subdomain registered for the account?\n${text}`);
    console.log(`  deployed ${name} (${build})`);
    return url;
  }

  /** Only names that nobody else uses: teardown deletes them with their data. */
  function refuseForeign() {
    for (const name of ALL) {
      const r = wrangler(["deployments", "list", "--name", name], { quiet: true, allowFail: true });
      if (r.ok) throw new Error(`A Worker called ${name} exists on this account, and this checkout did not make it. Nothing was changed.`);
      if (!ABSENT.test(r.text)) throw new Error(`Could not find out whether ${name} exists. Nothing was changed.\n${r.text}`);
    }
  }

  async function deployAll() {
    let s = state();
    if (s) console.log("Deploying over the Workers from an earlier run with --keep.");
    else {
      refuseForeign();
      s = { made: [], token: randomBytes(32).toString("hex"), secret: randomBytes(32).toString("hex"), build: "v1" };
    }
    save(s);
    const secrets = join(stateDir, "secrets.json");
    writeFileSync(secrets, JSON.stringify({ ADMIN_TOKEN: s.token, INTERNAL_SECRET: s.secret }), { mode: 0o600 });
    try {
      s.urls ??= {};
      for (const name of [MAIN, ...Object.values(GENS)]) {
        // Written down first: a deploy that fails half-way is still torn down.
        if (!s.made.includes(name)) s.made.push(name);
        save(s);
        s.urls[name] = deployOne(name, s.build, secrets);
        save(s);
      }
    } finally {
      rmSync(secrets, { force: true });
    }
    await Promise.all(Object.values(s.urls).map((u) => waitHealthy(u, s.build, 180)));
    return s;
  }

  function teardown() {
    const s = state();
    if (!s) return console.log("Nothing to tear down: this checkout has deployed nothing.");
    const left = [];
    for (const name of ALL.filter((n) => s.made.includes(n))) {
      // --force also deletes the Durable Object namespaces, with everything stored in them.
      const r = wrangler(["delete", name, "--force"], { quiet: true, allowFail: true });
      const gone = r.ok || ABSENT.test(r.text);
      console.log(`  ${gone ? "deleted" : "NOT DELETED"} ${name}`);
      if (!gone) { left.push(name); console.error(r.text); }
    }
    for (const name of left.length ? [] : s.made) {
      const r = wrangler(["deployments", "list", "--name", name], { quiet: true, allowFail: true });
      if (r.ok) left.push(name);
    }
    if (left.length) {
      save({ ...s, made: left });
      throw new Error(`Still there: ${left.join(", ")}. Run teardown again, or delete them in the dashboard (Workers & Pages). They are disarmed and idle, so they cost nothing but their storage.`);
    }
    rmSync(stateDir, { recursive: true, force: true });
    console.log("All Workers of the lab are gone, with their objects and secrets.");
  }

  return { state, save, deployAll, teardown };
}
