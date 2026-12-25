/** What is left of the tail with a variant: how the slow requests (over 20 ms) of a case were served. */
import { drive } from "@bench/drive.js";
import { build } from "@bench/workload.js";
import type { ElasticSystem } from "@bench/elastic.js";
import { SETS } from "./cases.js";
import { make, VARIANTS } from "./variants.js";
const [set = "tune", name = "rich burst-a", variant = "ask+puts+peak"] = process.argv.slice(2);
void VARIANTS;
const c = SETS[set]![name]!;
for (const seed of c.seeds.slice(0, 4)) {
  const sys = make(variant, seed) as ElasticSystem;
  const spawned: [number, string][] = [];
  let zero = 0;
  const w = build({ ...c.spec, seed });
  const how = new Map<number, string>();
  const inner = sys.reserve.bind(sys);
  sys.reserve = async (r) => {
    zero ||= sys.clock.t - r.t;
    const cloud: any = [...sys.clouds.values()][0];
    const here = () => [...cloud.nodes.entries()].filter(([n]: any) => n.includes(`/copy/${r.region}/`)) as [string, any][];
    const listed = here().filter(([, x]) => x.ready && !x.retired);
    const lead = [...cloud.nodes.entries()].find(([n, x]: any) => n.includes("/leader/") && x.active && !x.movedTo) as any;
    const b0 = listed.map(([, x]) => x.desk("budget"));
    const scarce = b0.some((d) => d.scarce);
    const v = await inner(r);
    how.set(r.id, !listed.length ? "no copy here" : scarce ? "scarce mode" : lead[1].pool().count < 4 * r.est ? "leader dry" : "copy dry, leader has units");
    return v;
  };
  const { attempts } = await drive(sys, w, { ...c.opts, log: true });
  const ok = attempts.filter((a) => a.verdict === "ok" && a.t0 >= (c.opts?.warmMs ?? 0));
  const slow = ok.filter((a) => a.t1 - a.t0 > 20);
  const by: Record<string, number> = {};
  for (const a of slow) by[how.get(a.r.id)!] = (by[how.get(a.r.id)!] ?? 0) + 1;
  console.log(variant, name, seed, `${ok.length} ok, ${slow.length} over 20 ms:`, JSON.stringify(by));
}
