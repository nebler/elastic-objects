/** Where are the units when a call is refused although the budget could cover it? tsx src/wrong.ts <variant> <case> <seed> */
import { drive } from "@bench/drive.js";
import { build } from "@bench/workload.js";
import type { ElasticSystem } from "@bench/elastic.js";
import { SETS } from "./cases.js";
import { make } from "./variants.js";

const [variant = "ask+puts", name = "poor burst-a", seed = "101"] = process.argv.slice(2);
const sys = make(variant, Number(seed)) as ElasticSystem;
const seen = new Map<number, any>();
const inner = sys.reserve.bind(sys);
sys.reserve = async (r) => {
  const v = await inner(r);
  if (v !== "refused") return v;
  const cloud: any = [...sys.clouds.values()][0];
  const nodes = [...cloud.nodes.entries()] as [string, any][];
  const leader = nodes.filter(([n]) => n.includes("/leader/")).map(([, x]) => x).find((x) => x.active && !x.movedTo);
  const copies = nodes.filter(([n]) => n.includes("/copy/")).map(([n, x]) => ({ n: n.split("/")[3], share: x.share().count, unissued: x.desk("budget").put - (leader.books.get(n)?.put.budget ?? 0), returning: x.returning.flatMap((y: any) => Object.values(y.ranges).flat()).reduce((s: number, [a, b]: any) => s + b - a, 0) }));
  seen.set(r.id, { pool: leader.pool().count, share: copies.reduce((s, c) => s + c.share, 0), unissued: copies.reduce((s, c) => s + c.unissued, 0), returning: copies.reduce((s, c) => s + c.returning, 0), held: [...leader.books.values()].reduce((s: number, b: any) => s + Math.max(0, b.held.budget ?? 0), 0) });
  return v;
};
const { attempts } = await drive(sys, build({ ...SETS.tune![name]!.spec, seed: Number(seed) }), { ...SETS.tune![name]!.opts, log: true });
const wrong = attempts.filter((a) => a.false && a.verdict === "refused");
const all = attempts.filter((a) => a.verdict === "refused").length;
const mean = (k: string) => wrong.reduce((s, a) => s + seen.get(a.r.id)[k], 0) / Math.max(1, wrong.length);
console.log(variant, name, seed, `refused ${all}, wrongly ${wrong.length}; wanted ${(wrong.reduce((s, a) => s + a.r.est, 0) / wrong.length).toFixed(0)}, waited ${(wrong.reduce((s, a) => s + a.t1 - a.t0, 0) / wrong.length).toFixed(0)} ms;`, "mean units at that moment:", ["pool", "share", "unissued", "returning", "held"].map((k) => `${k} ${mean(k).toFixed(0)}`).join(", "));
