/**
 * Throughput and latency of a ticket sale in the simulator, in virtual time:
 * 5 regions, 49% stock, 20% join, 30% buy, 1% addTickets, open loop.
 *
 * Measured for 5 s after 2 s of warm-up, in which the copies start.
 *
 *   ../experiments/limits/node_modules/.bin/tsx bench/sim.ts [path to another runtime/, or ""] [first | retry]
 *
 * The last argument sends an idempotency key with every write, as a first
 * attempt or as a possible retry.
 *
 * `cpu µs/op` is real time spent per op by the whole simulation on this
 * machine. It is noisy; use it only to compare two runs made side by side.
 */
import { resolve } from "node:path";

const root = resolve(process.argv[2] || `${import.meta.dirname}/..`);
const { SimWorld } = await import(`${root}/src/core/sim.ts`);
const { TicketSale } = await import(`${root}/examples/ticket-sale.ts`);
const keyed = process.argv[3];

const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
const SEEDS = Number(process.env.SEEDS ?? 8);
const pct = (xs: number[], p: number) => xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))] ?? NaN;
const show = (xs: number[]) => `${pct(xs, 0.5).toFixed(1)} / ${pct(xs, 0.99).toFixed(0)}`;

console.log("| offered/s | ok/s | failed | stock | join | buy | addTickets | rows per write op | messages per op | cpu µs/op |\n|---|---|---|---|---|---|---|---|---|---|");
for (const rate of [200, 1000, 3000]) {
  const lat: Record<string, number[]> = { stock: [], join: [], buy: [], addTickets: [] };
  let ok = 0, failed = 0, writes = 0, rows = 0, messages = 0;
  const cpu0 = process.cpuUsage();
  for (let seed = 1; seed <= SEEDS; seed++) {
    const w = new SimWorld(TicketSale.core ?? TicketSale, { seed });
    await w.run(async () => {
      await w.client.reset({ tickets: 1_000_000 });
      const start = w.clock.now() + 2000;
      let [r0, m0] = [-1, 0];
      const tasks: Promise<void>[] = [];
      for (let i = 0; w.clock.now() < start + 5000; i++) {
        if (r0 < 0 && w.clock.now() >= start) [r0, m0] = [w.storage.rows, w.messages];
        const u = w.rand();
        const op = u < 0.49 ? "stock" : u < 0.69 ? "join" : u < 0.99 ? "buy" : "addTickets";
        const t0 = w.clock.now();
        const opts = keyed && op !== "stock" ? { key: `k${i}`, first: keyed === "first" } : undefined;
        tasks.push(w.client.call(REGIONS[i % 5]!, op, op === "addTickets" ? { n: 1 } : { userId: `u${i}` }, opts).then((o: { ok: boolean }) => {
          if (t0 < start) return;
          if (!o.ok) return void failed++;
          ok++;
          if (op !== "stock") writes++;
          lat[op]!.push(w.clock.now() - t0);
        }));
        await w.clock.sleep(-Math.log(1 - w.rand()) * (1000 / rate));
      }
      await Promise.all(tasks);
      rows += w.storage.rows - r0;
      messages += w.messages - m0;
    });
  }
  const { user, system } = process.cpuUsage(cpu0);
  console.log(`| ${rate} | ${(ok / SEEDS / 5).toFixed(0)} | ${failed} | ${show(lat.stock!)} | ${show(lat.join!)} | ${show(lat.buy!)} | ${show(lat.addTickets!)} | ${(rows / writes).toFixed(2)} | ${(messages / ok).toFixed(2)} | ${((user + system) / ok).toFixed(0)} |`);
}
