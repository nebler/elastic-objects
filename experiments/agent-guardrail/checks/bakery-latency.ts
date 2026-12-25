/** Written after the runs: how much does the bakery's latency on the runtime depend on my choice of load and stock? Medians in virtual ms, 4 seeds each, no faults. */
import { world as elastic } from "@kit/elastic";
import { world as plain } from "@kit/plain";
import { Harness } from "./harness.js";
const med = (xs: number[]) => Math.round([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!);
const objects = { "A/bakery-1": plain, "B/bakery-1": elastic, "C/bakery-1": elastic } as Record<string, any>;
console.log("| stock (g, eggs) | mean pause of a caller | " + Object.keys(objects).join(" | ") + " |\n|---|---|---|---|---|");
for (const params of [{ flour: 45_000, eggs: 700 }, { flour: 60_000, eggs: 900 }, { flour: 600_000, eggs: 9000 }])
  for (const pause of [20, 60, 200, 1000]) {
    const cells = [];
    for (const [name, world] of Object.entries(objects)) {
      const { object } = await import(`../subjects/${name}/object.ts`);
      const by: Record<string, number[]> = {};
      for (let seed = 1; seed <= 4; seed++) {
        const w = await world(object, params, seed);
        const h = new Harness(w, false);
        await w.run(() => h.crowd(9, 10, pause, (_c, i) => { h.timed = i >= 2; return h.call("bake", { flour: h.int(50, 300), eggs: h.int(1, 4) }, w.regions[_c % 3]); }));
        for (const e of h.events) if (e.timed) (by[e.region] ??= []).push(e.end - e.start);
      }
      cells.push(["us-east", "eu", "asia"].map((r) => med(by[r]!)).join(" / "));
    }
    console.log(`| ${params.flour}, ${params.eggs} | ${pause} ms | ${cells.join(" | ")} |`);
  }
process.exit(0);
