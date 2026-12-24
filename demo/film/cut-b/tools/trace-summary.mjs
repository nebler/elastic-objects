import { readFileSync } from "node:fs";
const t = JSON.parse(readFileSync(new URL("../data/trace.json", import.meta.url)));
for (let i = 0; i < t.samples.length; i += Math.ceil(t.samples.length / 24)) { const s = t.samples[i], c = (m) => `${s[m].client.ok.toFixed(0)}/${s[m].client.err.toFixed(0)} p50 ${s[m].client.p50.toFixed(0)}`; console.log(s.t.toFixed(1).padStart(5), s.elastic.leader.padEnd(8), JSON.stringify(Object.values(s.elastic.copies)), JSON.stringify(Object.values(s.elastic.shares)), "sold", s.elastic.sold, s.plain.sold, "|", c("elastic"), "|", c("plain")); }
const k = {}; for (const e of t.events) k[e.kind] = (k[e.kind] ?? 0) + 1; console.log(k, t.audit, t.soldAt, t.samples.at(-1).elastic.client.totals, t.samples.at(-1).plain.client.totals);
