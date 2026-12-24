// Records one run of the real local demo into data/trace.json.
//   cd demo && npm run showcase                       # one terminal
//   MY_SERVER=1 node demo/film/cut-b/tools/record-trace.mjs       # another
// Every request goes to both backends. The crowd is steered on a fixed schedule;
// everything else in the trace is what the backends reported.
import { writeFileSync, mkdirSync } from "node:fs";
const B = process.env.URL ?? "http://localhost:8788";
const OUT = new URL("../data/trace.json", import.meta.url);
const get = (p) => fetch(B + p, { signal: AbortSignal.timeout(4000) }).then((r) => r.json());
const post = (p, b) => fetch(B + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
const crowdIn = (to, w) => Object.fromEntries(["us-east", "us-west", "eu", "asia", "sa"].map((r) => [r, r === to ? w : (1 - w) / 4]));
const US = { "us-east": 0.42, "us-west": 0.3, eu: 0.12, asia: 0.06, sa: 0.1 };
const BROWSING = { read: 0.65, join: 0.2, buy: 0.15 };
const RUSH = { read: 0.35, join: 0.1, buy: 0.55 };
const TICKETS = 3000;
// Daylight moves west, so the crowd does too: Americas, Asia, Europe, South America.
const PLAN = [
  { at: 4, name: "crowd", drive: { rate: 250, weights: US, mix: BROWSING, easeS: 3 } },
  { at: 20, name: "asia", drive: { weights: crowdIn("asia", 0.62), easeS: 2.5 } },
  { at: 33, name: "eu", drive: { weights: crowdIn("eu", 0.62), easeS: 2.5 } },
  { at: 47, name: "sa", drive: { weights: crowdIn("sa", 0.7), easeS: 1 } },
  { at: 57, name: "rush", drive: { mix: RUSH, weights: { "us-east": 0.25, "us-west": 0.15, eu: 0.25, asia: 0.2, sa: 0.15 }, easeS: 1.5 } },
];
const config = await get("/api/config");
if (!config.runtime) throw new Error("this is the mock backend; the trace must come from the real one");
// Starting a run resets whatever is on the server, so never do it to someone else's.
if (process.env.MY_SERVER !== "1") throw new Error("set MY_SERVER=1 to confirm that you started this showcase server");
if ((await get("/control/status")).running) throw new Error("a run is already in progress on this server");
await post("/control/start", { scenario: "live", tickets: TICKETS, drive: { rate: 20, weights: US, mix: BROWSING } });
const t0 = Date.now();
const samples = [], beats = [], events = [], seen = new Set();
let soldAt = null, next = 0;
while (true) {
  const t = (Date.now() - t0) / 1000;
  if (next < PLAN.length && t >= PLAN[next].at) { const b = PLAN[next++]; await post("/control/drive", b.drive); beats.push({ t, name: b.name }); }
  const polled = await Promise.all([get("/api/elastic/stats"), get("/api/plain/stats"), get("/control/status")]).catch(() => null);
  if (!polled) { await post("/control/stop", {}).catch(() => {}); throw new Error(`the host stalled at ${t.toFixed(1)} s; not a usable run`); }
  const [e, p, c] = polled;
  for (const ev of e.events ?? []) { const k = JSON.stringify(ev); if (ev.t >= t0 - 50 && !seen.has(k)) { seen.add(k); events.push({ ...ev, t: (ev.t - t0) / 1000 }); } }
  const cl = (m) => { const s = c.modes[m]; return { sent: s.sentPerSec, ok: s.okPerSec, err: s.errPerSec, p50: s.p50Ms, totals: s.totals, receipts: s.receipts }; };
  samples.push({
    t: (Date.now() - t0) / 1000, weights: c.frame?.weights, rate: c.frame?.rate,
    elastic: { leader: e.leaderRegion, copies: e.copies, shares: e.shares, pool: e.pool, sold: e.sold, remaining: e.remaining, client: cl("elastic") },
    plain: { sold: p.sold, remaining: p.remaining, client: cl("plain") },
  });
  if (e.remaining <= 0 && soldAt === null) { soldAt = t; console.log("sold out at", t); }
  if ((soldAt !== null && t > soldAt + 3) || t > 150) break;
  await new Promise((r) => setTimeout(r, Math.max(0, 100 - ((Date.now() - t0) / 1000 - t) * 1000)));
}
await post("/control/stop", {});
await new Promise((r) => setTimeout(r, 2500));
// A run in which this computer dropped or delayed requests says nothing about the objects.
const shed = Math.max(...["elastic", "plain"].map((m) => samples.at(-1)[m].client.totals.hostShed));
const gap = Math.max(...samples.slice(1).map((x, i) => x.t - samples[i].t));
if (soldAt === null || shed > 0 || gap > 1.5) throw new Error(`unusable run: ${shed} requests dropped by the host, ${gap.toFixed(1)} s without a sample, sold out: ${soldAt}`);
const audit = { elastic: await get("/api/elastic/audit"), plain: await get("/api/plain/audit") };
events.sort((a, b) => a.t - b.t);
mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
writeFileSync(OUT, JSON.stringify({ recordedAt: new Date(t0).toISOString(), config, tickets: TICKETS, plan: PLAN, beats, soldAt, audit, events, samples }));
console.log(JSON.stringify(audit), samples.length, "samples", events.length, "events", JSON.stringify(samples.at(-1).elastic.client.totals), JSON.stringify(samples.at(-1).plain.client.totals));
