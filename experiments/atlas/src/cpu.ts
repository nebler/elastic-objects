/** npm run cpu: real CPU of one read of the objects that look at every key, against a plain Map. Wall clock, this machine. */
import { performance } from "node:perf_hooks";
import { Leaderboard, Presence } from "../objects/index.js";

const time = (f: () => unknown) => {
  for (let i = 0; i < 5; i++) f();
  const xs: number[] = [];
  const until = performance.now() + 700;
  while (performance.now() < until || xs.length < 5) {
    const t = performance.now();
    f();
    xs.push(performance.now() - t);
  }
  return xs.sort((a, b) => a - b)[xs.length >> 1]!;
};
const ctx = { region: "eu", replica: "eu/0", origin: "eu", now: 1e6, stalenessMs: 0, sinceSyncMs: 0 };
const table = [];
for (const n of [100, 1000, 10_000, 30_000]) {
  const keys = Array.from({ length: n }, (_, i) => `p${i}`);
  const cells = Object.fromEntries(keys.map((k, i) => [k, [999_000 + (i % 900)]]));
  const lb = { best: cells };
  const pr = { last: Object.fromEntries(keys.map((k, i) => [k, [2 * (999_000 + (i % 900))]])) };
  const map = new Map(keys.map((k, i) => [k, 999_000 + (i % 900)]));
  table.push({
    keys: n,
    "top(10), elastic ms": +time(() => Leaderboard.core.read("top", lb, { n: 10 }, ctx)).toFixed(3),
    "top(10), Map ms": +time(() => [...map].sort((a, b) => b[1] - a[1]).slice(0, 10)).toFixed(3),
    "online, elastic ms": +time(() => Presence.core.read("online", pr, undefined, ctx)).toFixed(3),
    "online, Map ms": +time(() => [...map.values()].filter((t) => 1e6 - t < 10_000).length).toFixed(3),
  });
}
console.table(table);
