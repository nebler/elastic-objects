// Open-loop benchmark: plain vs elastic against a running `npm run dev`.
//
//   node scripts/bench.mjs [--url http://localhost:8787] [--rates 500,1000,2000,4000]
//                          [--secs 15] [--tickets 2000] [--modes plain,elastic]
//
// ok/s = successes / (time from the first measured request until the last one
// was answered), so a lagging host lowers it instead of being hidden.
//
// Mix 80% stock / 15% join / 5% buy. Client regions are weighted like the
// simulation: us-east .35, eu .30, us-west .15, asia .15, sa .05.
import http from "node:http";

// A bounded keep-alive pool: global fetch opens a socket per in-flight request,
// which on macOS ends in thousands of TIME_WAIT sockets and stalled connects.
const agent = new http.Agent({ keepAlive: true, maxSockets: Number(process.env.SOCKETS ?? 256) });
function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, agent, headers: body ? { "content-type": "application/json" } : {} }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, reason: `http ${res.statusCode}` }); }
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const URL_ = arg("url", "http://localhost:8787");
const RATES = arg("rates", "500,1000,2000,4000").split(",").map(Number);
const SECS = Number(arg("secs", "15"));
const TICKETS = Number(arg("tickets", "2000"));
const MODES = arg("modes", "plain,elastic").split(",");
const WARMUP = Number(arg("warmup", "3"));

const REGIONS = [["us-east", 0.35], ["eu", 0.3], ["us-west", 0.15], ["asia", 0.15], ["sa", 0.05]];
const pickRegion = () => {
  let u = Math.random();
  for (const [r, w] of REGIONS) if ((u -= w) < 0) return r;
  return "us-east";
};

const post = (path, body) => request("POST", URL_ + path, body);
const get = (path) => request("GET", URL_ + path);

async function one(mode, i, stats) {
  const region = pickRegion();
  const u = Math.random();
  const op = u < 0.8 ? "stock" : u < 0.95 ? "join" : "buy";
  const t0 = performance.now();
  let res;
  try {
    res = op === "stock" ? await get(`/api/${mode}/stock?region=${region}`) : await post(`/api/${mode}/${op}`, { region, userId: `u${i}` });
  } catch (e) {
    res = { ok: false, reason: String(e.message).includes("timeout") ? "timeout" : "network" };
  }
  const ms = performance.now() - t0;
  if (!stats) return;
  const failed = res.ok === false && res.reason !== "sold_out";
  const why = res.detail === "host saturated" ? "shed" : res.reason;
  if (failed) stats.errors[why] = (stats.errors[why] ?? 0) + 1;
  else {
    stats.ok++;
    stats.lat.push(ms);
    if (op === "buy" && res.ok) stats.sold++;
    if (op === "buy" && res.reason === "sold_out") stats.soldOut++;
  }
}

async function run(mode, rate) {
  await post(`/api/${mode}/reset`, { tickets: TICKETS });
  const stats = { ok: 0, errors: {}, lat: [], sold: 0, soldOut: 0 };
  const inflight = new Set();
  const start = performance.now();
  const total = (WARMUP + SECS) * rate;
  let measureStart = 0;
  for (let i = 0; i < total; i++) {
    const due = start + (i * 1000) / rate;
    const wait = due - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    const measuring = i >= WARMUP * rate;
    if (measuring && !measureStart) measureStart = performance.now();
    const p = one(mode, i, measuring ? stats : null).finally(() => inflight.delete(p));
    inflight.add(p);
  }
  await Promise.all(inflight);
  const end = performance.now();
  const elapsed = (end - start) / 1000;
  const measured = (end - measureStart) / 1000;
  await new Promise((r) => setTimeout(r, 1000));
  const audit = await get(`/api/${mode}/audit`);
  const statsSrv = await get(`/api/${mode}/stats`);
  stats.lat.sort((a, b) => a - b);
  const pct = (p) => (stats.lat.length ? stats.lat[Math.floor(p * (stats.lat.length - 1))].toFixed(0) : "-");
  const errs = Object.values(stats.errors).reduce((a, b) => a + b, 0);
  const copies = Object.values(statsSrv.copies ?? {}).reduce((a, b) => a + b, 0);
  return {
    mode,
    offered: rate,
    okPerSec: Math.round(stats.ok / measured),
    errorPct: ((100 * errs) / (stats.ok + errs)).toFixed(1),
    errors: JSON.stringify(stats.errors),
    p50: pct(0.5),
    p99: pct(0.99),
    sold: audit.sold,
    oversold: audit.oversold,
    dupes: audit.duplicateTickets,
    copies,
    leader: statsSrv.leaderRegion,
    lagS: (elapsed - WARMUP - SECS).toFixed(1),
  };
}

const rows = [];
for (const rate of RATES) for (const mode of MODES) {
  const r = await run(mode, rate);
  rows.push(r);
  console.log(JSON.stringify(r));
}
console.log("\n| mode | offered/s | ok/s | errors | p50 ms | p99 ms | sold | oversold | dup | copies | lag s |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.mode} | ${r.offered} | ${r.okPerSec} | ${r.errorPct}% | ${r.p50} | ${r.p99} | ${r.sold} | ${r.oversold} | ${r.dupes} | ${r.copies} | ${r.lagS} |`);
