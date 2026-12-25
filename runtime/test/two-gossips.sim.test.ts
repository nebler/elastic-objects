/** A retired copy's last gossip must not run beside another one: if its message is lost, its writes would be lost too. */
import { expect, it } from "vitest";
import { SimWorld } from "../src/core/sim.js";
import { counter, defineElastic, quantity } from "../src/index.js";

const Budget = defineElastic({
  name: "Budget",
  state: { left: quantity(), n: counter() },
  create: (s, { units }: { units: number }) => s.left.put(units),
  methods: ({ merge }) => ({
    give: merge((s, { n }: { n: number }) => {
      s.left.put(n);
      s.n.add(1);
    }),
  }),
});

it("a write survives if the last gossip of its copy is lost while the copy is asked to gossip again", async () => {
  let lose = false;
  const w = new SimWorld(Budget.core, { seed: 1, fault: ({ method, args }) => (lose && method === "gossip" && JSON.stringify(args).includes('"+') ? ((lose = false), "request") : null) });
  await w.run(() => w.client.create({ units: 1000 }));
  const leader: any = [...w.nodes.values()].find((n: any) => n.name.includes("/leader/"));
  const name: string = await w.run(() => leader.spawnCopy("eu") as Promise<string>);
  const copy: any = w.nodes.get(name);
  await w.advance(1500);
  await w.run(async () => {
    expect(await copy.op({ op: "give", args: { n: 7 }, origin: "eu" })).toMatchObject({ ok: true, served: name });
    while (copy.gossiping) await copy.gossiping;
    lose = copy.pendingCount > 0;
    expect(lose).toBe(true);
    copy.retire();
    await w.clock.sleep(2);
    await copy.handle("flush", {});
  });
  expect(lose).toBe(false);
  await w.advance(5000);
  const audit: any = await w.run(() => w.client.audit());
  expect(audit.problems).toEqual([]);
  expect(Object.values(audit.state.n)).toEqual([[1, 1]]);
});
