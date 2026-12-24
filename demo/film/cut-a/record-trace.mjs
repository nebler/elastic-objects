// Records one real run of the local demo as data, not pixels: every request
// (when, from which region, what came back, which ticket number) plus the
// objects' own stats and event log. The film's sale scene replays this file.
//
//   node record-trace.mjs      (starts and stops its own local worker on port 8840)
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8840);
const API = `http://127.0.0.1:${PORT}/api`;
const TICKETS = 3000;
const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];
// The showcase models one object at 50 requests/s. SLOW=2 halves that limit and
// the crowd together, which keeps the ratio and spares a busy laptop.
const SLOW = Number(process.env.SLOW ?? 2);
const CPU_MS = 20 * SLOW, RATE = 200 / SLOW;
const crowd = (main, share) => REGIONS.map((r) => (r === main ? share : (1 - share) / 4));
// [until second, rate, region weights, share of requests that buy]
const PLAN = [
  [3, 20 / SLOW, [0.42, 0.3, 0.1, 0.05, 0.13], 0.4],
  [10, RATE, [0.5, 0.26, 0.1, 0.05, 0.09], 0.4],
  [17, RATE, crowd("eu", 0.64), 0.4],
  [24, RATE, crowd("asia", 0.68), 0.4],
  [31, RATE, crowd("sa", 0.7), 0.45],
  [90, RATE, [0.25, 0.15, 0.25, 0.2, 0.15], 0.6],
].map(([t, ...r]) => [t * SLOW, ...r]);

const free = (p) => new Promise((res) => { const s = createServer().once("error", () => res(false)).once("listening", () => s.close(() => res(true))); s.listen(p); });
if (!(await free(PORT))) { console.error(`port ${PORT} is busy`); process.exit(2); }

const child = spawn(process.execPath, ["scripts/serve.mjs", "--var", `CPU_MS_PER_OP:${CPU_MS}`, "--var", "MAX_INFLIGHT:1500"], { cwd: join(here, "../../worker"), stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT: String(PORT) } });
const stop = () => child.kill("SIGINT");
process.on("exit", stop);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(1));
for (let i = 0; ; i++) {
  if (await fetch(`${API}/config`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) break;
  if (i > 200 || child.exitCode !== null) throw new Error("the worker did not start");
  await new Promise((r) => setTimeout(r, 300));
}

let seed = 7;
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (w) => { let x = rand() * w.reduce((a, b) => a + b); for (let i = 0; i < w.length; i++) if ((x -= w[i]) < 0) return i; return 0; };
const post = (m, op, body) => fetch(`${API}/${m}/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

await Promise.all(["plain", "elastic"].map((m) => post(m, "reset", { tickets: TICKETS })));
await new Promise((r) => setTimeout(r, 1000));
const T0 = Date.now();
const now = () => (Date.now() - T0) / 1000;
// req: [sent s, answered s, region index, op 0 read/1 join/2 buy, result, ticket id or -1]; result 0 ok, 1 refused, 2 sold out, 3 error
const req = { plain: [], elastic: [] };
const stats = { plain: [], elastic: [] };
let open = 0, n = 0, due = 0, soldOutAt = null, last = 0;
const poll = setInterval(() => {
  for (const m of ["plain", "elastic"]) {
    const at = now();
    fetch(`${API}/${m}/stats`).then((r) => r.json()).then((s) => {
      stats[m].push({ at, ...s });
      if (m === "elastic" && s.remaining <= 0) soldOutAt ??= at;
    }).catch(() => {});
  }
}, 400);
function send(m, region, op, userId) {
  const t = now(); open++;
  const p = op === 0 ? fetch(`${API}/${m}/stock?region=${REGIONS[region]}`).then((r) => r.json()) : post(m, op === 1 ? "join" : "buy", { region: REGIONS[region], userId });
  p.then((r) => (r.ok === false ? (r.reason === "overloaded" ? 1 : r.reason === "sold_out" ? 2 : 3) : 0) + (r.ticketId ?? -1) * 10 + 10)
    .catch(() => 13 - 10)
    .then((c) => { open--; req[m].push([+t.toFixed(3), +now().toFixed(3), region, op, c % 10, Math.floor(c / 10) - 1]); });
}
await new Promise((done) => {
  last = now();
  const tick = setInterval(() => {
    const t = now();
    const [, rate, w, buy] = PLAN.find((p) => t < p[0]) ?? PLAN.at(-1);
    due += (t - last) * rate; last = t;
    while (due >= 1) {
      due--; n++;
      const region = pick(w), x = rand(), op = x < buy ? 2 : x < buy + 0.18 ? 1 : 0;
      for (const m of ["plain", "elastic"]) send(m, region, op, `u${n}`);
    }
    if (t > 85 * SLOW || (soldOutAt !== null && t > soldOutAt + 1.5)) { clearInterval(tick); done(); }
  }, 5);
});
while (open > 0) await new Promise((r) => setTimeout(r, 50));
await new Promise((r) => setTimeout(r, 800));
clearInterval(poll);
const audit = Object.fromEntries(await Promise.all(["plain", "elastic"].map(async (m) => [m, await fetch(`${API}/${m}/audit`).then((r) => r.json())])));

const events = new Map();
for (const s of stats.elastic) for (const e of s.events ?? []) events.set(`${e.t}|${e.kind}|${e.region}|${e.detail}`, { ...e, t: +((e.t - T0) / 1000).toFixed(3) });
const slim = (s) => ({ at: +s.at.toFixed(3), leader: s.leaderRegion, copies: REGIONS.map((r) => s.copies?.[r] ?? 0), shares: REGIONS.map((r) => s.shares?.[r] ?? 0), pool: s.pool, sold: s.sold, remaining: s.remaining, joined: s.joined });
for (const m of ["plain", "elastic"]) req[m].sort((a, b) => a[0] - b[0]);
const tally = Object.fromEntries(["plain", "elastic"].map((m) => { const ids = req[m].filter((r) => r[3] === 2 && r[4] === 0).map((r) => r[5]); return [m, { requests: req[m].length, ok: req[m].filter((r) => r[4] === 0).length, refused: req[m].filter((r) => r[4] === 1).length, errors: req[m].filter((r) => r[4] === 3).length, bought: ids.length, distinctTickets: new Set(ids).size }]; }));
const out = { recorded: new Date(T0).toISOString(), how: "real local workerd run; regions' latency and one object's limit are modelled", cpuMsPerOp: CPU_MS, offeredPerSec: RATE, tickets: TICKETS, regions: REGIONS, plan: PLAN, soldOutAt, tally, audit,
  events: [...events.values()].filter((e) => e.t > -0.5).sort((a, b) => a.t - b.t), stats: { plain: stats.plain.map(slim), elastic: stats.elastic.map(slim) }, req };
writeFileSync(process.env.OUT ?? join(here, "trace.json"), JSON.stringify(out));
console.log(JSON.stringify({ soldOutAt, tally, audit }, null, 1));
stop();
await new Promise((r) => child.on("exit", r));
process.exit(0);
