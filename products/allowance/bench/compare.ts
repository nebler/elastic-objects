/**
 * Time to a decision, per region: the allowance against one central atomic
 * reservation, and how the last tenth of the money goes. SIMULATED: virtual
 * time, the runtime's table of round trips, 1 ms of CPU per call and 2 ms per
 * storage commit are assumptions. `npm run bench -- --rate 40 --seconds 60`
 */
import { parseArgs } from "node:util";
import { SimWorld } from "../../../runtime/src/core/sim.js";
import { typedClient } from "../../../runtime/src/core/typed.js";
import { Central } from "../test/baselines.js";
import { REGIONS, STEADY, world } from "../test/world.js";

const { values } = parseArgs({ options: { rate: { type: "string", default: "40" }, seconds: { type: "string", default: "60" }, seeds: { type: "string", default: "3" } } });
const RATE = Number(values.rate); // reservations per second and region
const SECONDS = Number(values.seconds);
const SEEDS = Number(values.seeds);

const at = (xs: number[], q: number) => (xs.length ? xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))]! : NaN);
const show = (xs: number[]) => `${at(xs, 0.5).toFixed(0)} / ${at(xs, 0.99).toFixed(0)}`;

interface Target {
  w: SimWorld;
  open(budget: number): Promise<void>;
  reserve(region: number, amount: number): Promise<{ hold: unknown } | null>;
  settle(region: number, hold: unknown, amount: number, used: number): Promise<unknown>;
}
function central(seed: number): Target {
  const w = new SimWorld(Central.core, { seed, config: STEADY });
  const o = typedClient(Central, w.client);
  const get = (r: number) => o.get("b", { region: REGIONS[r]! });
  return {
    w,
    open: async (amount) => void (await o.create("b", { amount })),
    reserve: async (r, amount) => ((await get(r).reserve({ amount })) ? { hold: 0 } : null),
    settle: (r, _h, amount, used) => get(r).settle({ back: amount - used }),
  };
}
function elastic(seed: number): Target {
  const x = world({ seed });
  return {
    w: x.w,
    async open(amount) {
      await x.create("b", { amount });
      await x.warm("b");
    },
    async reserve(r, amount) {
      const got = await x.service(r).reserve({ allowance: "b", call: "bench", amount });
      return got.granted ? { hold: got.hold } : null;
    },
    settle: (r, hold, _a, used) => x.service(r).settle({ hold: hold as string, used }),
  };
}

async function run(t: Target, budget: number) {
  return t.w.run(async () => {
    await t.open(budget);
    const rows0 = t.w.storage.rows;
    const start = t.w.clock.now();
    const ms: number[][] = REGIONS.map(() => []);
    const lastTenth: number[] = [];
    const refused: number[] = [];
    let made = 0, spent = 0, held = 0, refusedWithMoney = 0;
    const jobs: Promise<void>[] = [];
    for (let i = 0; i < RATE * SECONDS * REGIONS.length; i++) {
      jobs.push((async () => {
        await t.w.clock.sleep((i / (RATE * REGIONS.length)) * 1000);
        const r = i % REGIONS.length;
        const amount = 2000 + Math.floor(t.w.rand() * 6000);
        const scarce = spent + held > 0.9 * budget;
        const t0 = t.w.clock.now();
        const got = await t.reserve(r, amount);
        const took = t.w.clock.now() - t0;
        if (!got) {
          refused.push(took);
          if (budget - spent - held >= amount) refusedWithMoney++;
          return;
        }
        (scarce ? lastTenth : ms[r]!).push(took);
        made++;
        held += amount;
        await t.w.clock.sleep(1000 + t.w.rand() * 3000);
        const used = Math.floor(amount * (0.2 + 0.6 * t.w.rand()));
        await t.settle(r, got.hold, amount, used);
        held -= amount;
        spent += used;
      })());
    }
    await Promise.all(jobs);
    return { ms, lastTenth, refused, made, spent, refusedWithMoney, rows: (t.w.storage.rows - rows0) / Math.max(1, made), virtual: t.w.clock.now() - start };
  });
}

console.log(`SIMULATED. ${RATE} reservations/s in each of ${REGIONS.length} regions for ${SECONDS} s, ${SEEDS} seeds. ms, p50 / p99\n`);
const total = RATE * SECONDS * REGIONS.length * 2500; // roughly what they cost
for (const [title, budget] of [["enough money", 10 * total], ["money for about half of it", 0.5 * total]] as const) {
  console.log(`### ${title}\n\n| | ${REGIONS.join(" | ")} | last tenth | refusals | refused although it would have fit | spent of budget | rows written per call |\n|---|${"---|".repeat(REGIONS.length + 5)}`);
  for (const [name, make] of [["central", central], ["allowance", elastic]] as const) {
    const all: Awaited<ReturnType<typeof run>>[] = [];
    for (let s = 1; s <= SEEDS; s++) all.push(await run(make(s), budget));
    const join = (f: (r: (typeof all)[0]) => number[]) => all.flatMap(f);
    const mean = (f: (r: (typeof all)[0]) => number) => all.reduce((n, r) => n + f(r), 0) / all.length;
    const over = Math.max(...all.map((r) => r.spent)) > budget;
    console.log(`| ${name} | ${REGIONS.map((_, r) => show(join((x) => x.ms[r]!))).join(" | ")} | ${budget > total ? "–" : show(join((x) => x.lastTenth))} | ${budget > total ? "–" : show(join((x) => x.refused))} | ${((100 * mean((x) => x.refusedWithMoney)) / (RATE * SECONDS * REGIONS.length)).toFixed(1)}% | ${((100 * mean((x) => x.spent)) / budget).toFixed(1)}%${over ? " OVER" : ""} | ${mean((x) => x.rows).toFixed(1)} |`);
  }
  console.log();
}
