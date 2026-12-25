/** Is the referee fair? Properties that must hold whatever the numbers are. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { drive } from "../src/drive.js";
import { SYSTEMS } from "../src/systems.js";
import { type Request, type System, type Verdict, World, usageOf } from "../src/world.js";
import { build } from "../src/workload.js";

const spec = { seed: 3, seconds: 20, rate: 30, fill: 0.6 };
const run = async (name: string, over = {}) => (await drive(await SYSTEMS[name]!(1), build({ ...spec, ...over }))).metrics;

for (const name of ["A", "L", "C", "C=", "D", "D-durable", "D+", "D-queued", "E", "E*"])
  test(`${name} never overspends when holds are true bounds`, async () => assert.equal((await run(name)).overspend, 0));

test("a central check refuses nobody whom the judge would have funded", async () => {
  for (const name of ["A", "L"]) assert.equal((await run(name)).avoidableShare, 0);
});
test("the systems that are known to overspend are caught", async () => {
  for (const name of ["B", "D-federate"]) assert.ok((await run(name)).overspend > 0.01, name);
});
test("an equal split with money to spare is caught refusing", async () => assert.ok((await run("C=", { fill: 1.2 })).falseRefusals > 0));

test("the judge catches a liar", async () => {
  class Liar extends World implements System {
    async start() {}
    async reserve(r: Request): Promise<Verdict> {
      await this.clock.sleep(5);
      return r.id % 2 ? "refused" : "ok";
    }
    async settle() {}
    usage() {
      return usageOf(this);
    }
  }
  const { metrics: m } = await drive(new Liar(1), build({ ...spec, fill: 3 }));
  assert.equal(m.falseRefusals, Math.floor(m.requests / 2));
});
test("the same seed gives the same run", async () => {
  for (const name of ["E*", "D"]) assert.deepEqual(await run(name), await run(name));
});
