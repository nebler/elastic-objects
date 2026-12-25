// Cuts the benchmark's two traces in half by request count: "-a" is for tuning, "-b" for reporting.
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL("./build/bench/traces/", import.meta.url);
for (const name of ["azure-conv", "burstgpt"]) {
  const tr = JSON.parse(readFileSync(new URL(`${name}.json`, dir)));
  const mid = tr.t.length >> 1;
  for (const [half, lo, hi] of [["a", 0, mid], ["b", mid, tr.t.length]]) {
    const cut = (k) => tr[k].slice(lo, hi);
    writeFileSync(new URL(`${name}-${half}.json`, dir), JSON.stringify({ source: tr.source, t: cut("t").map((x) => x - tr.t[lo]), in: cut("in"), out: cut("out") }));
  }
}
