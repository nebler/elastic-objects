/** node margins.mjs [result ...]     how far the adaptive policy is from the better of the two others, load by load */
import { readFileSync } from "node:fs";

const names = process.argv.slice(2);
const mid = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const rows = (names.length ? names : ["envelope", "envelope-high"]).flatMap((n) => JSON.parse(readFileSync(new URL(`results/${n}.json`, import.meta.url))).rows);
const at = Map.groupBy(rows, (r) => `${r.point.demand} ${r.point.rate}`);
const ms = (x) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
console.log("| demand | req/s | central p50 / p99 | tuned | adaptive | central $ | tuned $ | adaptive $ | $ over central | served: central, tuned, adaptive | adaptive + early start $ |\n|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|");
for (const [k, rs] of at) {
  const get = (s, f) => { const xs = rs.filter((r) => r.system === s).map((r) => r.m[f]); return xs.length ? mid(xs) : NaN; };
  // Two hand settings: the cheaper one that serves as much.
  const tuned = get("E*slow", "ok") >= get("E*", "ok") - 0.005 && get("E*slow", "cost") < get("E*", "cost") ? "E*slow" : "E*";
  const lat = (s) => `${ms(get(s, "p50"))} / ${ms(get(s, "p99"))}`;
  const c = (s) => get(s, "cost").toFixed(2);
  const ok = (s) => (100 * get(s, "ok")).toFixed(0);
  const [demand, rate] = k.split(" ");
  // Units that were refused cost less than served ones, so a central object that sheds has no comparable bill.
  const more = get("A", "ok") > 0.99 ? `${(100 * (get("X", "cost") / get("A", "cost") - 1)).toFixed(0)}%` : "–";
  console.log(`| ${demand} | ${rate} | ${lat("A")} | ${lat(tuned)} | ${lat("X")} | ${c("A")} | ${c(tuned)} | ${c("X")} | ${more} | ${ok("A")}, ${ok(tuned)}, ${ok("X")}% | ${c("X+")} |`);
}
